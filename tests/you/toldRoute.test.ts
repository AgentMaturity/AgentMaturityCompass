import { expect, test, vi } from "vitest";
import type { NativeTaskApiContext } from "../../src/api/nativeTasksRouter.js";
import { handleToldRoute } from "../../src/api/toldRouter.js";
import * as turns from "../../src/prompt/told/toldInTurn.js";
import { NativeTaskDescriptors, type NativeTaskDescriptor } from "../../src/studio/nativeTaskDescriptors.js";
import { callRoute } from "../helpers/routeCall.js";
import { at, ownHome, PERSON } from "../settings/home.js";

ownHome();
const chat = "a".repeat(64), parent = "b".repeat(64);
const send = (query = "?chat=" + chat + "&question=1", signed = true, owner = false) =>
  callRoute((path, method, req, res, workspace) => handleToldRoute(path, method, req, res, { workspace,
    ...(signed ? { nativeTasks: { principalId: PERSON, ...(owner ? { owner: {} } : {}) } as NativeTaskApiContext } : {}) }), at.project, "GET", "/api/v1/told" + query);

test("the answer requires sign-in, one question number and a chat belonging to the caller", async () => {
  expect((await send("", false)).status).toBe(503);
  for (const query of ["", "?chat=a&question=0", "?chat=a&question=1&question=2"]) expect((await send(query)).status).toBe(400);
  expect((await send("/other")).status).toBe(404);
  vi.spyOn(NativeTaskDescriptors.prototype, "read").mockReturnValue({ principalId: "another" } as NativeTaskDescriptor);
  expect(await send()).toMatchObject({ status: 404, json: { code: "CHAT_NOT_FOUND" } });
});

test("copied answers follow the original record and protect owner words even in the download", async () => {
  const read = vi.spyOn(NativeTaskDescriptors.prototype, "read").mockImplementation(id => ({
    sessionId: id, principalId: PERSON, agentId: "default", ...(id === chat ? { forkedFrom: { taskId: parent } } : {})
  }) as NativeTaskDescriptor);
  const turn = vi.spyOn(turns, "toldInTurn").mockImplementation(async (_, record) => record.sessionId === chat ? "copied" : {
    message: 1, sessionId: parent, agentId: "default", ai: { provider: "local", model: "tiny" }, at: 100, requests: 1, check: "same",
    before: { questions: 0, files: 0, toolResults: 0, olderParts: false }, results: 0,
    parts: [{ kind: "file", title: "Plan", from: "folder", text: "Private plan", missing: null, length: 12, hidden: false, since: 1, step: 1, row: { number: 1, id: "one", sha256: "a".repeat(64) } }]
  });
  const answer = await send();
  expect(answer).toMatchObject({ status: 200, headers: { "cache-control": "no-store" }, json: { data: { sessionId: parent, parts: [{ text: null, missing: "owner-only" }] } } });
  expect(answer.body).not.toContain("Private plan");
  expect((await send(undefined, true, true)).body).toContain("Private plan");
  turn.mockResolvedValueOnce("nothing");
  expect((await send()).json).toMatchObject({ code: "NOTHING_TOLD" });
  read.mockReturnValueOnce({ principalId: PERSON, sessionId: chat, forkedFrom: { taskId: parent } } as NativeTaskDescriptor).mockReturnValue(null);
  expect((await send()).json).toMatchObject({ code: "OLDER_CHAT" });
  read.mockImplementation(() => { throw new Error("disk"); });
  expect(await send()).toMatchObject({ status: 409, json: { code: "CHAT_UNREADABLE" } });
});
