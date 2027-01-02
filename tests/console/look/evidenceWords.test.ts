import { describe, expect, test } from "vitest";
import { STRENGTHS, strengthName } from "../../../src/console/assets/look/parts/strength.js";
import { seal } from "../../../src/console/assets/look/parts/seal.js";
import {
  TEXTS, chainWords, checkWords, clock, count, day, dayInside, factWords, found, important, inked, notShown, sealOf
} from "../../../src/console/assets/evidence/words.js";

/** Every sentence of the pages Evidence and One record that depends on what the server answered. */
const NOW = new Date(2026, 11, 22, 14, 5).getTime();
const at = (hour: number, minute = 0, date = 22, year = 2026) => new Date(year, 11, date, hour, minute).getTime();
const CHAIN = { checkedAt: at(14), ok: true, end: "fits", records: 100, texts: "verified", keyPinned: true, problem: null };

describe("days and numbers", () => {
  test("a day is called today, or by its date, and a year only when it is another one", () => {
    expect([day(at(0), NOW), dayInside(at(9), NOW), day(at(9, 0, 3), NOW), day(at(9, 0, 3, 2025), NOW)])
      .toEqual(["Today", "today", "3 December", "3 December 2025"]);
    expect([clock(at(9, 5)), inked(NOW)]).toEqual(["09:05", "22 DEC 2026"]);
  });

  test("one record, two records, and a part of many", () => {
    expect([count(1, "record"), count(48207, "record"), found(0, false), found(50, true)])
      .toEqual(["1 record", "48,207 records", "0 records", "The newest 50 records. There are more."]);
  });

  test("the front page shows what the server marked, in its order", () => {
    expect(important([{ id: 1, front: true }, { id: 2, front: false }, { id: 3, front: true }]).map(({ id }: { id: number }) => id)).toEqual([1, 3]);
  });
});

describe("the chain of all records", () => {
  test("is whole only when the check said so, and names what came after it", () => {
    expect(chainWords(CHAIN, 100, NOW)).toEqual({ state: "whole", title: "No record is missing from the chain.", lines: ["Last check today, 14:00."] });
    expect(chainWords(CHAIN, 101, NOW).lines).toEqual(["Last check today, 14:00. 1 record came after it."]);
  });

  test("says what the check did not do", () => {
    expect(chainWords({ ...CHAIN, texts: "not-read", keyPinned: false }, 100, NOW).lines).toEqual(["Last check today, 14:00.",
      "AMC checked the seals of all records, not the stored texts.", "AMC checked with the key on this computer."]);
  });

  test("is grey before the first check and after one that did not finish", () => {
    expect(chainWords(null, 9, NOW)).toMatchObject({ state: "grey", title: "AMC has not checked the chain yet." });
    expect(chainWords({ ...CHAIN, ok: null, problem: { recordId: null, words: "The workspace moved." } }, 9, NOW))
      .toMatchObject({ state: "grey", lines: ["The workspace moved.", "Last check today, 14:00."] });
  });

  test("is broken with the way on, and leads to the record only when the server knows it", () => {
    const words = "The check failed. Run amc verify in the workspace folder.";
    expect(chainWords({ ...CHAIN, ok: false, problem: { recordId: "r-7", words } }, 9, NOW))
      .toEqual({ state: "broken", title: "The chain of records does not fit any more.", lines: [words, "Last check today, 14:00."], first: "r-7" });
    expect(chainWords({ ...CHAIN, ok: false, problem: { recordId: null, words } }, 9, NOW).first).toBeNull();
  });
});

describe("what a record says", () => {
  test.each([
    ["Decision", "APPROVE_EXECUTE", ["Decision", "Yes", false]],
    ["Scope", "workspace", ["What it holds for", "Every agent that AMC controls", false]],
    ["Change", "revoke", ["Change", "The account was closed", false]],
    ["Reason", "Denied", ["Reason", "No reason given", false]],
    ["Reason", "It saved letters alone.", ["Reason", "It saved letters alone.", false]],
    ["Action", "WRITE_LOW", ["Action", "Small changes", false]],
    ["Who can decide", "OWNER, AUDITOR", ["Who may decide", "Owner or Auditor", false]],
    ["Stop", "kill-1", ["Stop", "kill-1", true]],
    ["Stage", "credentials-verified", ["Stage", "The sign-in was right", false]],
    ["Tool", "fs.write", ["Tool", "fs.write", false]],
    ["Agent", "constructor", ["Agent", "constructor", false]]
  ])("%s: %s", (name, value, words) => { expect(factWords({ name, value })).toEqual(words); });

  test("a name that somebody chose stays letter for letter, also when it looks like a code", () => {
    for (const name of ["Who", "Agent", "Account", "Tool", "Model", "AI company", "Rules", "Reason", "Applies to"])
      for (const value of ["billing_helper", "HTTP_POST", "john_smith"]) expect(factWords({ name, value })[1]).toBe(value);
    const stop = [{ name: "Scope", value: "tool_class" }, { name: "Applies to", value: "WRITE_LOW" }];
    expect(stop.map(factWords)[1]).toEqual(["Applies to", "Small changes", false]);
  });

  test("no code of the server is left as it is", () => {
    for (const value of ["SOME_NEW_CODE", "kill_switch_active", "ERROR"]) expect(factWords({ name: "Result", value })[1]).not.toMatch(/_|^[A-Z]{2,}$/);
  });

  test("the end of a request is a day and a time, and an odd value stays as it came", () => {
    expect(factWords({ name: "Expires", value: new Date(NOW).toJSON() })[1]).toBe("22 December 2026, 14:05");
    expect(factWords({ name: "Expires", value: "soon" })[1]).toBe("soon");
  });

  test("each kind says what it does not show, and an unknown kind says little", () => {
    const of = (kind: string, strength = "seen", type = "X") => notShown({ kind, strength, type });
    expect(of("decision")).toContain("That the decision was right.");
    expect(of("action", "told")).toContain("That the other program told the truth.");
    expect(of("action", "seen", "TOOL_CALL_DENIED")).toContain("Why the agent wanted to do it.");
    expect(of("toString")).toEqual(["More than AMC wrote down here."]);
  });

  test("a strength that this page does not know is never drawn as a strong one", () => {
    expect([strengthName("told"), strengthName("later"), strengthName("constructor")]).toEqual(["Another program said so", "Not checked yet", "Not checked yet"]);
    expect(Object.keys(STRENGTHS)).toEqual(["checked", "seen", "told", "said", "made", "none"]);
  });
});

describe("the check of one record", () => {
  const FITS = { ok: true, checkedAt: at(14, 5), seal: "fits", text: "fits", before: "fits", after: "fits", keyPinned: true };
  test("everything fits", () => {
    expect(checkWords(FITS, "kept")).toEqual({ good: true, title: "Checked at 14:05. Nothing changed.",
      lines: ["The words fit the seal.", "The seal fits the records before and after it."] });
    expect(checkWords({ ...FITS, before: "first", after: "last", keyPinned: false }, "kept").lines.slice(1))
      .toEqual(["It is the only record of the chain.", "AMC checked with the key on this computer."]);
  });

  test("words that are gone are no alarm, and AMC does not say that it checked them", () => {
    expect(checkWords({ ...FITS, ok: false, text: "not-read" }, "removed")).toMatchObject({ good: null, title: "Checked at 14:05. The seal fits.",
      lines: [`AMC did not check the words. ${TEXTS.removed}`, "The seal fits the records before and after it."] });
  });

  test("a record without a seal is not called whole or broken", () => {
    const words = checkWords({ ...FITS, ok: false, seal: "none", after: "last" }, "kept");
    expect(words).toMatchObject({ good: null, title: "Checked at 14:05. This record has no seal." });
    expect(words.lines).toContain("It fits the record before it. Nothing came after it yet.");
    expect(sealOf({ signed: false, text: "kept" })).toBe("none");
  });

  test.each([["seal", "broken", "The seal does not fit this record."], ["text", "changed", "The words do not fit the seal."],
    ["before", "broken", "It does not fit the record before it."], ["after", "broken", "The record after it does not fit."]])("%s %s", (part, value, line) => {
    const check = { ...FITS, ok: false, [part]: value };
    expect(checkWords(check, "kept")).toMatchObject({ good: false, title: "Checked at 14:05. Do not rely on this record." });
    expect(checkWords(check, "kept").lines).toEqual([line, "Run amc verify in the workspace folder."]);
    expect(sealOf({ signed: true, text: "kept" }, check)).toBe("broken");
  });

  test("the picture of the seal says in words what it shows, and words of a person stay words", () => {
    const drawn = String(seal({ state: "broken", words: "<img>", label: "Broken seal" }));
    expect(drawn).toContain('role="img" aria-label="Broken seal"');
    expect(drawn).toContain("&lt;img&gt;");
    expect(drawn.match(/clipPath id/g)).toHaveLength(2);
    expect(sealOf({ signed: true, text: "changed" })).toBe("broken");
    expect(sealOf({ signed: true, text: "removed" })).toBe("whole");
  });
});

test("a chain with no checked end cannot claim that every record is here", () => {
  for (const end of ["not-checked", "newer", undefined]) {
    expect(chainWords({ ...CHAIN, end, newer: 3 }, 100, NOW).title).not.toContain("No record is missing");
  }
  expect(chainWords({ ...CHAIN, end: "newer", newer: 3 }, 100, NOW)).toMatchObject({ state: "grey", title: "The chain of records fits.",
    lines: ["AMC notes its end whenever a chat or a run ends. 3 records came after the last note.", "Last check today, 14:00."] });
});

test("folders distinguish same-minute files and only name readers and count papers when supplied", async () => {
  const { drawer } = await import("../../../src/console/assets/evidence/folders.js");
  const file = { scopeType: "AGENT", scopeId: "one", generatedTs: at(14) };
  const files = [{ ...file, binderId: "x", caseFile: { reader: { name: "<b>Lena" }, papers: [{}] } }, { ...file, binderId: "y" }];
  const view = String(drawer({ files, names: {}, owner: true }));
  expect(view).toContain("&lt;b&gt;Lena");
  expect(view).toContain("1 paper");
  expect(view).not.toContain("0 papers");
  expect(view).toContain("File 1");
  expect(view).toContain("File 2");
  expect(view).toContain("./auditBinder?binderId=y");
});

test.each([
  ["quick", "The whole check also looks for missing records at the end."],
  ["no-note", "There is no note yet of where the records ended."],
  ["unread-note", "AMC could not read its note of where the records ended."],
  ["other-store", "The chats of this folder lie in another store."],
  ["fewer", "An earlier check saw more records than this one."]
])("Evidence explains why the end is unknown for %s", (why, words) => {
  const shown = chainWords({ ...CHAIN, end: "not-checked", why }, 100, NOW);
  expect(shown.state).toBe("grey");
  expect(shown.lines[0]).toContain(words);
});
