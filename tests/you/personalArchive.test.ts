import { writeFileSync } from "node:fs";
import { join } from "node:path";
import { expect, test, vi } from "vitest";
import { bringOldChats, deleteOldChats, oldChat, oldChats, searchOldChats } from "../../src/studio/oldChats.js";
import { takeOut } from "../../src/you/takeOut.js";
import { at, leave, ownHome, PERSON, SOMEBODY } from "../settings/home.js";
import { bringLines } from "../../src/settings/transfer.js";

ownHome();
const older = { program: "codex", title: "Trip", folder: "Maps", source: "one", at: 100, cut: false,
  turns: [{ who: "you" as const, text: "Where is Lima?" }] } as const;
const trip = { ...older, turns: [...older.turns] };

test("import replaces a chat by source, keeps the newest first and searches all words", () => {
  expect(oldChats(PERSON)).toEqual({ chats: [], problem: null });
  const [one, two] = bringOldChats(PERSON, [trip, { ...trip, at: 200, title: "Train", source: "two" }]);
  const [changed] = bringOldChats(PERSON, [{ ...trip, turns: [{ who: "ai", text: "Peru" }] }]);
  expect(changed?.id).toBe(one?.id);
  expect(oldChats(PERSON).chats).toEqual([two, changed]);
  expect(oldChat(PERSON, one!.id).turns).toEqual([{ who: "ai", text: "Peru" }]);
  expect(() => oldChat(SOMEBODY, one!.id)).toThrow(/not here/);
  expect(searchOldChats(PERSON, "LIMA maps")).toEqual([{ id: two!.id, said: "Where is Lima? …" }]);
  expect(searchOldChats(PERSON, "trip")).toEqual([{ id: one!.id, said: "" }]);
  expect(searchOldChats(PERSON, " ")).toEqual([]);
  writeFileSync(join(at.home, "state", "old-chats", PERSON, one!.id + ".json"), "{");
  expect(() => oldChat(PERSON, one!.id)).toThrow(/cannot read/);
  expect(deleteOldChats(PERSON, [one!.id])).toBe(1);
  expect(deleteOldChats(PERSON, [one!.id])).toBe(0);
  expect(oldChats(PERSON).chats).toEqual([two]);
});

test("a damaged chat list cannot be overwritten by a new import or removal", () => {
  bringOldChats(PERSON, [trip]);
  writeFileSync(join(at.home, "state", "old-chats", PERSON + ".json"), "{");
  expect(oldChats(PERSON).problem).toContain("cannot read");
  expect(() => bringOldChats(PERSON, [trip])).toThrow(/nothing changed/);
  expect(() => deleteOldChats(PERSON, [])).toThrow(/nothing changed/);
});

vi.mock("../../src/fleet/registry.js", async importOriginal => ({
  ...await importOriginal<typeof import("../../src/fleet/registry.js")>(), listAgents: () => [{ id: "desk" }]
}));
vi.mock("../../src/auth/authApi.js", async importOriginal => ({
  ...await importOriginal<typeof import("../../src/auth/authApi.js")>(), usersConfigPath: (workspace: string) => workspace, listVerifiedUsers: () => ({ users: [{}, {}] })
}));
vi.mock("../../src/session/chatRows.js", async importOriginal => ({
  ...await importOriginal<typeof import("../../src/session/chatRows.js")>(),
  listChats: (_workspace: string, agent: string, options: { signedIn?: string }) => {
    const row = { number: "1", name: "../../Plan!", begun: "browser", at: 100, sessionId: "safe" };
    return { rows: options.signedIn === undefined ? [] : agent === "desk" ? [row] : [row,
      { ...row, number: "2", name: "Secret", private: true }, { ...row, number: "3", name: "Anonymous", begun: "terminal" },
      { ...row, number: "4", name: "Blank", sessionId: null }], notes: [] };
  }
}));
vi.mock("../../src/studio/nativeTaskExport.js", () => ({ chatFile: () => ({ text: "<p>Our plan</p>" }) }));

test("a shared workspace archive includes only attributable public chats and explains omissions", async () => {
  bringOldChats(PERSON, [trip]);
  leave({ "look.theme": "dark" });
  bringLines(PERSON, [{ kind: "language", text: "Speak Hindi" }]);
  const request = { workspace: at.project, person: PERSON, signedIn: "asha" };
  const copy = await takeOut(request);
  expect(copy).toMatchObject({ chats: 1, lines: 1, settings: 1 });
  expect(copy.left).toEqual([expect.stringContaining("private"), expect.stringContaining("terminal"), expect.stringContaining("Blank"), expect.stringContaining("other programs")]);
  const zip = copy.zip.toString("utf8");
  for (const word of ["chats/001 Plan.html", "<p>Our plan</p>", "Speak Hindi", "look.theme", "chats.json", "read-me.txt"]) expect(zip).toContain(word);
  expect(zip).not.toMatch(/Secret|Anonymous|Lima/);
  await expect(takeOut({ ...request, still: () => { throw new Error("signed out"); } })).rejects.toThrow("signed out");
  await expect(takeOut({ workspace: at.project, person: SOMEBODY })).resolves.toMatchObject({ chats: 0, settings: 0, lines: 0, left: [] });
});
