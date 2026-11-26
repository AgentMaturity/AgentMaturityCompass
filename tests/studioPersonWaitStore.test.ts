/**
 * Review M1-1, Studio side, against the real store: while a real Studio task's turn waits on a real signed approval
 * request (built Studio, the stub provider, the operator check that needs WRITE_HIGH approval), the check Studio's client
 * applies to a person-wait notice confirms that request and refuses anything else. No mocked projection.
 */
import { afterEach, expect, test } from "vitest";
import { sessionWaitJustified } from "../src/studio/nativeTaskGuidance.js";
import { publicTaskHttpFixture, type PublicTaskFixture } from "./helpers/publicTaskHttpFixture.js";

const fixtures: PublicTaskFixture[] = [];
afterEach(async () => { for (const f of fixtures.splice(0).reverse()) await f.close(); });

test("a pending request of the task's own session is a justified wait; another id, session or expiry is not", async () => {
  const f = await publicTaskHttpFixture("success", "sqlite"); fixtures.push(f);
  const admission = await f.request("/api/v1/native-tasks", { body: f.input("Run the operator check.", true) });
  expect(admission.status).toBe(202);
  const taskId = admission.body.data.taskId as string;
  let task = (await f.poll(taskId)).task;
  for (const deadline = Date.now() + 30_000; task.approvals.length === 0; task = (await f.poll(taskId)).task) {
    expect(Date.now() < deadline && ["starting", "running"].includes(task.state)).toBe(true);
    await new Promise(done => setTimeout(done, 100));
  }
  expect(task.state).toBe("running");
  const [approval] = task.approvals, sessionId = task.sessionId!;
  const wait = { kind: "approval" as const, approvalRequestId: approval!.approvalRequestId, expiresTs: approval!.expiresTs };
  expect(sessionWaitJustified(f.workspace, sessionId, "default", sessionId, wait)).toBe(true);
  expect(sessionWaitJustified(f.workspace, sessionId, "default", "another-session", wait)).toBe(false);
  expect(sessionWaitJustified(f.workspace, sessionId, "default", sessionId, { ...wait, approvalRequestId: "invented-not-in-any-store" })).toBe(false);
  expect(sessionWaitJustified(f.workspace, sessionId, "default", sessionId, { ...wait, expiresTs: wait.expiresTs + 3_600_000 })).toBe(false);
  await f.settle(taskId);
  // Decided, it is no longer pending, so it no longer justifies a pause.
  expect(sessionWaitJustified(f.workspace, sessionId, "default", sessionId, wait)).toBe(false);
}, 90_000);
