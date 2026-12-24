/** What a person did with their own list of chats, in one file of the AMC home. */
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { describe, expect, test, vi } from "vitest";
import { chatMarks, markChats, MOST_MARKS } from "../src/studio/nativeTaskLocalData.js";
import { canonicalize } from "../src/utils/json.js";
import { at, ownHome, PERSON, SOMEBODY } from "./settings/home.js";

ownHome();
const A = "a".repeat(64), B = "b".repeat(64);
const file = (): string => join(at.home, "state", "chats", `${PERSON}.json`);
const leave = (content: string): void => { mkdirSync(dirname(file()), { recursive: true }); writeFileSync(file(), content); };
const refused = (run: () => unknown): unknown => { try { run(); } catch (error) { const { code, statusCode, message } = error as { code: string; statusCode: number; message: string }; return [code, statusCode, message]; } return null; };

describe("the marks of a person's chats", () => {
  test("a chat is put away and brought back, and nobody else sees it", () => {
    expect(chatMarks(PERSON)).toEqual({ marks: {}, problem: null });
    expect(markChats(PERSON, { [A]: { away: 3 }, [`program:${B}`]: { away: 0 } })).toEqual({ [A]: { away: 3 }, [`program:${B}`]: { away: 0 } });
    expect(chatMarks(SOMEBODY).marks).toEqual({});
    // The second change names one chat. The others may belong to another folder, so they stay.
    expect(markChats(PERSON, { [A]: { away: null } })).toEqual({ [`program:${B}`]: { away: 0 } });
    expect(chatMarks(PERSON).marks).toEqual({ [`program:${B}`]: { away: 0 } });
  });

  test("an answer that waits to be read is kept beside the other marks, and goes without them", () => {
    markChats(PERSON, { [A]: { pinned: true, seen: 0 }, [B]: { seen: 2 } });
    expect(markChats(PERSON, { [A]: { seen: null }, [B]: { seen: null } })).toEqual({ [A]: { pinned: true } });
  });

  test("an old chat that was brought back keeps the number of its messages", () => {
    expect(markChats(PERSON, { [A]: { away: null, back: 4 } })).toEqual({ [A]: { back: 4 } });
  });

  test("two windows that sort at the same time both count", () => {
    markChats(PERSON, { [A]: { away: 1 } });
    markChats(PERSON, { [B]: { away: 1 } });
    expect(Object.keys(chatMarks(PERSON).marks)).toEqual([A, B]);
  });

  test("a damaged file is not used and not written over, and AMC says so", () => {
    leave("{ not json");
    expect(chatMarks(PERSON)).toEqual({ marks: {}, problem: "AMC cannot read how you sorted your chats, so all of them stand in the list." });
    expect(refused(() => markChats(PERSON, { [A]: { away: 1 } }))).toEqual(["NATIVE_MARKS_DAMAGED", 409, "AMC could not keep this. The chat stands in the list as before."]);
    expect(readFileSync(file(), "utf8")).toBe("{ not json");
    leave(canonicalize({ type: "amc.chats", version: 2 }));
    expect(chatMarks(PERSON).problem).toContain("A newer AMC sorted your chats.");
  });

  test("a full file takes no new mark, and one can still be taken off", () => {
    const chats = Object.fromEntries(Array.from({ length: MOST_MARKS }, (_, index) => [String(index).padStart(64, "0"), { away: 1 }]));
    leave(canonicalize({ type: "amc.chats", version: 1, chats }));
    expect(refused(() => markChats(PERSON, { [A]: { away: 1 } }))).toEqual(["NATIVE_MARKS_TOO_MUCH_KEPT", 409,
      "AMC keeps 2,000 marks at most. Close chats for good that you do not need. Then try again."]);
    expect(Object.keys(chatMarks(PERSON).marks)).toHaveLength(MOST_MARKS);
    expect(Object.keys(markChats(PERSON, { ["0".repeat(64)]: { away: null } }))).toHaveLength(MOST_MARKS - 1);
  });

  test("a program that an AI started sorts nothing", () => {
    vi.stubEnv("CLAUDECODE", "1");
    expect(refused(() => markChats(PERSON, { [A]: { away: 1 } }))).toEqual(["NATIVE_MARKS_AGENT_PROCESS", 403, "Only a person can sort this list. Start AMC yourself and try again."]);
    expect(existsSync(file())).toBe(false);
  });
});
