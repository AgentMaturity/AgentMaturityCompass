/** The order of a person's list of chats (src/console/assets/chat/order.js). */
import { describe, expect, test } from "vitest";
import { groupsOf, ORDERS } from "../../src/console/assets/chat/order.js";
import { settingAt } from "../../src/settings/register.js";
import { chatMarks, markChats } from "../../src/studio/nativeTaskLocalData.js";
import { ownHome, PERSON } from "../settings/home.js";

ownHome();
const DAY = 86_400_000, now = Date.now();
const chat = (taskId: string, days: number, more: object = {}) => ({ taskId, name: taskId, ai: "Claude", updatedAt: now - days * DAY, ...more });
type Chat = ReturnType<typeof chat> & { readonly forkedFrom?: string };
const list = (chats: Chat[], order: string | undefined, pinned: string[] = []) =>
  (groupsOf(chats, order, { pinned: (one: Chat) => pinned.includes(one.taskId), name: (one: Chat) => one.name, ai: (one: Chat) => one.ai } as never) as { title: string; rows: { task: Chat; below?: number }[] }[])
    .map(({ title, rows }) => [title, ...rows.map(({ task, below }) => `${"> ".repeat(below ?? 0)}${task.taskId}`)]);

describe("the order of the chats", () => {
  test("by day, the newest first, when nobody chose", () => {
    const chats = [chat("old", 30), chat("today", 0), chat("week", 4)];
    expect(list(chats, undefined)).toEqual([["Today", "today"], ["Last 7 days", "week"], ["Earlier", "old"]]);
    expect(list(chats, "days")).toEqual(list(chats, undefined));
  });

  test("by name, with numbers as people count them", () => {
    expect(list([chat("b", 0, { name: "Letter 10" }), chat("a", 1, { name: "letter 9" }), chat("c", 2, { name: "Änderung" })], "name")).toEqual([["By name", "c", "a", "b"]]);
  });

  test("by AI, the one of the newest chat first", () => {
    expect(list([chat("one", 2), chat("two", 1, { ai: "GPT" }), chat("three", 3, { ai: "GPT" })], "ai")).toEqual([["GPT", "two", "three"], ["Claude", "one"]]);
  });

  test("copies stand below their chat, and a family stands where its newest chat would", () => {
    const family = [chat("root", 30), chat("copy", 9, { forkedFrom: "root" }), chat("copy of the copy", 0, { forkedFrom: "copy" }), chat("other", 1)];
    expect(list(family, "copies")).toEqual([["Today", "root", "> copy", "> > copy of the copy"], ["Yesterday", "other"]]);
    // The chat that a copy came from is put away or gone: the copy stands by itself.
    expect(list(family.slice(1), "copies")).toEqual([["Today", "copy", "> copy of the copy"], ["Yesterday", "other"]]);
  });

  test("pinned chats stand at the top in every order", () => {
    const chats = [chat("a", 0), chat("b", 1, { forkedFrom: "c" }), chat("c", 30)];
    for (const order of Object.keys(ORDERS)) expect(list(chats, order, ["c"])[0]).toEqual(["Pinned", "c"]);
    expect(list(chats, "copies", ["c"]).flat()).toContain("b");
  });

  test("the setting list.order and the menu have the same choices", () => {
    expect(settingAt("list.order").control).toMatchObject({ kind: "choice", values: ORDERS, default: "days" });
  });

  test("a pin is kept beside the other marks, and taking it off leaves them", () => {
    markChats(PERSON, { ["a".repeat(64)]: { away: 3 } });
    expect(markChats(PERSON, { ["a".repeat(64)]: { pinned: true } })).toEqual({ ["a".repeat(64)]: { away: 3, pinned: true } });
    markChats(PERSON, { ["a".repeat(64)]: { pinned: null } });
    expect(chatMarks(PERSON).marks).toEqual({ ["a".repeat(64)]: { away: 3 } });
  });
});
