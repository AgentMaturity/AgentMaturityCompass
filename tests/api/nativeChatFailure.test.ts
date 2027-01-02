import { afterEach, beforeEach, expect, test } from "vitest";
import { handleNativeTasksRoute, type NativeTaskApiContext } from "../../src/api/nativeTasksRouter.js";
import { setApiLogSink, type ApiErrorLogLine } from "../../src/api/requestContext.js";
import { STORE_ID_REFUSED } from "../../src/utils/pathSafety.js";
import { callRoute } from "../helpers/routeCall.js";

let lines: ApiErrorLogLine[] = [];
beforeEach(() => { lines = []; setApiLogSink(line => { lines.push(line); }); });
afterEach(() => setApiLogSink(null));

/** The list of chats, read by a service that fails with this error. */
const listThatFails = (error: Error) => {
  const nativeTasks = { service: { list: async () => { throw error; } }, principalId: "session:LOCAL_USER:ann", demo: false, nativeCsrfToken: "page",
    admissionActor: { userId: "ann", isAdmin: false, nativeCsrfToken: "page" }, executionAllowed: () => true } as unknown as NativeTaskApiContext;
  return callRoute((path, method, req, res) => handleNativeTasksRoute(path, method, req, res, { workspace: "/unused", nativeTasks }),
    "/unused", "GET", "/api/v1/native-tasks?agentId=default");
};

test("a chat request that AMC could not finish says what to do next, and only the log line holds the reason", async () => {
  const answer = await listThatFails(new Error("SQLITE_BUSY: database is locked at /private/records/amc.db"));
  const { requestId } = JSON.parse(answer.body) as { requestId: string };
  expect(answer.status).toBe(500);
  expect(answer.json).toEqual({ ok: false, error: "AMC could not finish this request. Check the chat before you try again.", requestId: expect.stringMatching(/^[0-9a-f-]{36}$/) });
  expect(lines).toEqual([expect.objectContaining({ level: "error", status: 500, requestId,
    detail: expect.objectContaining({ name: "Error", message: expect.stringContaining("SQLITE_BUSY") }) })]);
});

test("an id that a store refuses gets the same answer as on every other route", async () => {
  expect(await listThatFails(new Error('path escapes the chat folder: "../../private"')))
    .toMatchObject({ status: 400, json: { ok: false, error: STORE_ID_REFUSED } });
});
