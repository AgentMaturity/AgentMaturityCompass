import { expect, test, vi } from "vitest";
import { assertMayEnd, endHold, holdsFor, placeHold } from "../src/ops/holds/holdDesk.js";
import { readLegalHoldRegistry } from "../src/residency/legalHoldRegistry.js";
import { unlockVault } from "../src/vault/vault.js";
import { at } from "./settings/home.js";
import { ownWorkspace } from "./settings/workspace.js";

const users = vi.hoisted(() => vi.fn());
vi.mock("../src/auth/authApi.js", async original => ({ ...await original<typeof import("../src/auth/authApi.js")>(), listVerifiedUsers: users }));
vi.mock("../src/studio/closedChatWords.js", () => ({ chatsOfPerson: () => [
  { taskId: "first", sessionId: "early", continuedBy: "next" },
  { taskId: "next", sessionId: "recent", updatedAt: 5 },
  { taskId: "other", sessionId: "third", updatedAt: 2 }
] }));
vi.mock("../src/studio/nativeTaskNames.js", () => ({ nativeTaskNames: () => ({ look: vi.fn(), title: () => "Review" }) }));
ownWorkspace();

test("a chat hold includes earlier sessions and needs a different owner to release it when available", () => {
  const owner = { userId: "one", username: "Robin" }, second = { userId: "two", username: "Pat" };
  unlockVault(at.project);
  users.mockReturnValue({ users: [owner, second].map(person => ({ ...person, status: "ACTIVE", roles: ["OWNER"] })) });
  expect(() => placeHold(at.project, owner, { chat: "absent", reason: "Review" })).toThrow(/not in your list/);
  placeHold(at.project, owner, { chat: "next", reason: "Preserve review" });
  placeHold(at.project, owner, { reason: "Preserve all" });
  const { holds, chats } = holdsFor(at.project, owner);
  expect(chats.map(chat => chat.number)).toEqual(["next", "other"]);
  expect(holds).toContainEqual(expect.objectContaining({ by: "Robin", what: { kind: "everything" } }));
  const chat = holds.find(hold => hold.what.kind === "chat")!;
  expect(chat.what).toEqual({ kind: "chat", name: "Review" });
  expect(readLegalHoldRegistry(at.project).holds.find(hold => hold.holdId === chat.id)?.scope.sessionIds.slice().sort()).toEqual(["early", "recent"]);
  expect(() => assertMayEnd(at.project, owner, chat.id)).toThrow(/another owner/);
  endHold(at.project, second, chat.id);
  expect(holdsFor(at.project, owner).holds).toHaveLength(1);
  expect(() => endHold(at.project, second, chat.id)).toThrow(/ended already/);
  vi.stubEnv("AMC_NO_SIGN", "1");
  expect(() => placeHold(at.project, owner, { reason: "Review" })).toThrow(/locked/);
});
