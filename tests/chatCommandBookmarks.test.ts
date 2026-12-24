/** `/bookmark` and `/bookmarks` of the terminal chat: what they ask, what they save and what they refuse. */
import { beforeEach, describe, expect, test, vi } from "vitest";
import type { ChatCommandView } from "../src/setup/chat-commands/command.js";

const store = vi.hoisted(() => ({ create: vi.fn(), list: vi.fn(), navigate: vi.fn() }));
vi.mock("../src/setup/nativeInteractiveBookmarks.js", () => ({
  createNativeInteractiveBookmark: store.create,
  listNativeInteractiveBookmarks: store.list,
  navigateNativeInteractiveBookmark: store.navigate
}));
const { bookmark, bookmarks } = await import("../src/setup/chat-commands/bookmarks.js");

const saved = { name: "before the change", sessionId: "chat-1", turn: 3, sealEventHash: "a1b2" };
beforeEach(() => { for (const one of Object.values(store)) one.mockReset(); });

/** A chat whose person answers the questions with these lines. */
function chat(answers: readonly (string | null)[], over: Partial<ChatCommandView> = {}): { view: ChatCommandView; lines: string[] } {
  const lines: string[] = [], left = [...answers];
  const log = (line: string): void => { lines.push(line); };
  return { lines, view: {
    workspace: "/work", agentId: "default", provider: "anthropic", model: null, tools: "none", sessionId: "chat-1", copyWaits: false, summary: null,
    say: log, log, error: log, question: async () => left.shift() ?? null, amc: async () => ({ code: 0, stdout: "", truncated: false, cancelRequested: false }), ...over
  } as ChatCommandView };
}

describe("/bookmark", () => {
  test("saves the answer that the person names, and the last one when they name none", async () => {
    store.create.mockResolvedValue(saved);
    const one = chat(["before the change", " 3 "]);
    await bookmark.run("", one.view);
    expect(store.create).toHaveBeenLastCalledWith("/work", { name: "before the change", sessionId: "chat-1", turn: 3 });
    expect(one.lines).toEqual(["Bookmark saved: before the change · session chat-1 · turn 3 · seal a1b2"]);
    await bookmark.run("", chat(["last", ""]).view);
    expect(store.create).toHaveBeenLastCalledWith("/work", { name: "last", sessionId: "chat-1" });
  });

  test("saves nothing without a name, or when the chat closes at the second question", async () => {
    for (const answers of [[""], ["  "], [null], ["a name", null]]) await bookmark.run("", chat(answers).view);
    expect(store.create).not.toHaveBeenCalled();
  });

  test("refuses a number that is none, and a chat without a record", async () => {
    for (const turn of ["0", "-1", "two", "1.5"]) await expect(bookmark.run("", chat(["a name", turn]).view)).rejects.toThrow("Choose a positive sealed turn number.");
    for (const over of [{ sessionId: null }, { copyWaits: true }]) await expect(bookmark.run("", chat(["a name", "1"], over).view)).rejects.toThrow("Run a task or select its recorded session");
    expect(store.create).not.toHaveBeenCalled();
  });
});

describe("/bookmarks", () => {
  test("shows the list and the rows of the one that the person chooses, without signs that steer a terminal", async () => {
    store.list.mockReturnValue([{ ...saved, name: "red\u001b[31m" }, saved]);
    store.navigate.mockReturnValue({ bookmark: saved, events: [{ event_type: "assistant/block", id: "row-1", event_hash: "c3d4" }] });
    const one = chat(["2"]);
    await bookmarks.run("", one.view);
    expect(store.navigate).toHaveBeenCalledWith("/work", "before the change", saved);
    expect(one.lines.join("\n")).not.toContain("\u001b");
    expect(one.lines.slice(2)).toEqual([
      "2. before the change · session chat-1 · turn 3",
      "Verified bookmark: before the change · session chat-1 · turn 3 · seal a1b2",
      "  assistant/block · row-1 · c3d4",
      "Bookmark inspection complete; no writer acquired. Use /resume to select a session for a new task."
    ]);
  });

  test("asks nothing when there is none, opens none on a blank line, and refuses a number that is not in the list", async () => {
    store.list.mockReturnValue([]);
    const none = chat(["1"]);
    await bookmarks.run("", none.view);
    expect(none.lines).toHaveLength(1);
    store.list.mockReturnValue([saved]);
    for (const answer of ["", null]) await bookmarks.run("", chat([answer]).view);
    for (const answer of ["2", "0", "first"]) await expect(bookmarks.run("", chat([answer]).view)).rejects.toThrow("Choose a listed bookmark number.");
    expect(store.navigate).not.toHaveBeenCalled();
  });
});
