import { expect, test } from "vitest";
import { batches, entries, plan, reason, undoable } from "../../../src/console/assets/bring/facts.js";

test("a program with 1003 choices is read once in disjoint groups, each at most 1000", () => {
  const items = Array.from({ length: 1003 }, (_, i) => ({ id: String(i) }));
  const parts = batches([{ id: "codex", items }]);
  expect(parts.map((p: { items: string[] }) => p.items.length)).toEqual([1000, 3]);
  expect(parts.flatMap((p: { items: string[] }) => p.items)).toEqual(items.map(i => i.id));
});
test("only selected items go with the digest of their own preview, personal lines separately", () => {
  const line = { text: "<b>", holds: [], kind: "work" };
  const group = { name: "Codex", from: "codex", digest: "v1", items: [
    { id: "one", kind: "note", lines: [line, { ...line, text: null }], comes: true },
    { id: "two", kind: "tool", lines: [], comes: true },
    { id: "three", kind: "skill", lines: [], comes: false, why: "Already here" }
  ] };
  const rows = entries([group]);
  expect(plan(rows, {})).toEqual([]);
  const all = Object.fromEntries(rows.map((r: { key: string }) => [r.key, true]));
  expect(plan(rows, all)).toEqual([{ from: "codex", digest: "v1", items: ["one", "two"], lines: [{ kind: "work", text: "<b>" }] }]);
  expect(reason({ ...line, tooLong: true })).toContain("shorter");
  expect(reason({ ...line, holds: ["an email address"] })).toContain("an email address");
});
test("undo excludes changed, switched-off, missing and pre-existing lines", () => {
  const kept = { id: "x", from: "brought", on: true, at: "today" };
  expect(undoable([kept], "x")).toBe(true);
  for (const patch of [{ from: "you" }, { on: false }, { id: "y" }]) expect(undoable([{ ...kept, ...patch }], "x")).toBe(false);
});

import { lineLimit, report } from "../../../src/console/assets/bring/facts.js";
test("unavailable, full and paused storage have different consequences for selected lines", () => {
  const about = { allowed: true, on: false, limits: { lines: 2 }, lines: [{}] };
  expect(lineLimit(null, 0)).toBe("");
  expect(lineLimit(null, 1)).toContain("could not read");
  expect(lineLimit(about, 1)).toBe("");
  expect(lineLimit(about, 2)).toContain("room for 1 line.");
  expect(lineLimit({ ...about, damaged: true, reason: "Damaged." }, 1)).toBe("Damaged.");
  expect(report({ of: 2, brought: 1, left: [{ name: "A", why: "Taken." }] })).toEqual(["Copied 1 of 2.", "A · Taken."]);
  expect(report({ of: 2, takenBack: 2, left: [], kept: "Here" })).toEqual(["Took back 2 of 2.", "AMC put the files in Here."]);
});
