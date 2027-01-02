import { randomUUID } from "node:crypto";
import { afterEach, expect, test, vi } from "vitest";
import { defaultActionPolicy, initActionPolicy } from "../../src/governor/actionPolicyStore.js";
import { SessionHistoryRefused } from "../../src/session/sessionHistoryReader.js";
import { NativeTaskDescriptors } from "../../src/studio/nativeTaskDescriptors.js";
import * as projection from "../../src/studio/nativeTaskProjection.js";
import { taskQueue } from "../../src/studio/taskQueueStore.js";
import { mkdtempSync, realpathSync } from "node:fs";
import { tmpdir } from "node:os";
import { AMCNativeClient } from "../../src/sdk/nativeAgentClient.js";
import { join, resolve } from "node:path";
import { openSessionEventStore } from "../../src/persistence/openSessionEventStore.js";
import { initUsersConfig } from "../../src/auth/authApi.js";
import { validationOperatorFixture } from "../helpers/nativeValidationOperator.js";
import { pinWorkspaceMonitor } from "../helpers/trustContext.js";
import { a4, A4Project, aspireAnswers } from "./a4Harness.js";
import * as trees from "../../src/a4/draftWorktrees.js";

afterEach(() => { vi.restoreAllMocks(); vi.unstubAllEnvs(); });

test("a moving history on a finished draft does not cancel its sibling or lose the owner's review", async () => {
  // This history test stops before any archive operation, even on a separate-files host.
  vi.spyOn(trees, "draftZipAvailable").mockReturnValue(true);
  vi.spyOn(trees, "draftGitVersion").mockResolvedValue("git version 2.38.0");
  const root = realpathSync(mkdtempSync(join(tmpdir(), "amc-pair-")));
  const workspace = join(root, "workspace");
  vi.stubEnv("AMC_HOME", join(root, "home"));
  vi.stubEnv("AMC_VAULT_PASSPHRASE", randomUUID());
  vi.stubEnv("AMC_CONTROL_CHECKPOINT_DIR", join(root, "checkpoints"));
  vi.stubEnv("AMC_A4_PREVIEW", "1");
  validationOperatorFixture(workspace, "success");
  openSessionEventStore(workspace, "sqlite").close();
  const owner = { userId: initUsersConfig({ workspace, username: "pair-owner", password: randomUUID() }).owner.userId };
  pinWorkspaceMonitor(workspace);
  initActionPolicy(workspace, defaultActionPolicy());
  // The in-process route runs from src/. Keep the normal Studio bindings and start the built CLI.
  const start = AMCNativeClient.start.bind(AMCNativeClient);
  vi.spyOn(AMCNativeClient, "start").mockImplementation(options =>
    start(Object.assign(options, { command: [process.execPath, resolve("dist/cli.js")] as const })));
  const project = await A4Project.create(workspace, owner);
  await project.ok(owner, "/stages/aspire/answers", { answers: aspireAnswers() });
  const send = (action: string, body: object) => a4(workspace, owner, "POST", project.path + "/trial/drafts/" + action, body, { local: true });
  const input = { clientRequestId: randomUUID(), expectedHeadSeq: project.head, provider: "stub", connection: "sample", level: "review-merge",
    drafts: [{ file: "one.txt", example: "Fictional parcel A is late." }, { file: "two.txt", example: "Fictional parcel B arrived." }] };
  const review = await send("review", input);
  expect(review.status, JSON.stringify(review.body)).toBe(200);
  const { reviewDigest, parentTaskId, children } = review.body.data! as { reviewDigest: string; parentTaskId: string; children: { taskId: string }[] };
  const approved = { ...input, reviewDigest, confirmed: true };
  // Miss both automatic close reads. The owner must still be able to recover a signed close.
  const read = projection.readNativeTaskProjection;
  const lost = new Map<string, number>();
  const lostClose = vi.spyOn(projection, "readNativeTaskProjection").mockImplementation((...args) => {
    const snapshot = read(...args);
    if (snapshot.closed && (lost.get(args[1]) ?? 0) < 2) {
      lost.set(args[1], (lost.get(args[1]) ?? 0) + 1);
      throw new SessionHistoryRefused("UNREADABLE", "The child closed during another writer's commit.");
    }
    return snapshot;
  });
  const run = await send("run", approved);
  expect(run.body).toMatchObject({ data: { state: "working" } });
  const records = new NativeTaskDescriptors(workspace);
  await vi.waitFor(() => expect([...lost.values()]).toEqual([2, 2]), { timeout: 30_000, interval: 100 });
  expect(lost.size).toBe(2);
  lostClose.mockRestore();
  const queue = taskQueue(workspace);
  const interrupted = vi.spyOn(projection, "readNativeTaskProjection").mockImplementationOnce(() => {
    throw new SessionHistoryRefused("CHANGED", "A concurrent write moved the store head.");
  });
  const progress = await send("read", approved);
  expect(interrupted).toHaveBeenCalled();
  expect(progress.body).toMatchObject({ data: { state: "working" } });
  expect(queue.read(parentTaskId)?.state).toBe("CLAIMED");
  // Closing and authenticating the two sessions can finish on different ticks.
  // Poll only the documented in-progress state. Surface every refusal immediately.
  const ready = await vi.waitUntil(async () => {
    const result = await send("read", approved);
    if (result.status === 200 && result.body.data?.state === "working") return undefined;
    return result;
  }, { timeout: 15_000, interval: 100 });
  expect(ready.body).toMatchObject({ data: { state: "review" } });
  expect(children.map(c => records.read(c.taskId)?.closed)).toEqual([true, true]);
  const merge = { ...approved, mergeDigest: ready.body.data?.mergeDigest };
  for (const [action, code] of [["read", "UNREADABLE"], ["merge", "CHANGED"], ["merge", "UNREADABLE"]] as const) {
    interrupted.mockImplementationOnce(() => { throw new SessionHistoryRefused(code, "Cannot authenticate this read."); });
    const refused = await send(action, action === "merge" ? merge : approved);
    expect(refused).toMatchObject({ status: 409, body: { code: "A4_EVIDENCE_UNAVAILABLE" } });
    expect(refused.body).not.toHaveProperty("data.archive");
    expect(queue.read(parentTaskId)?.state).toBe("CLAIMED");
  }
  expect((await send("read", approved)).body.data?.mergeDigest).toEqual(merge.mergeDigest);
  expect(children.map(c => records.read(c.taskId)?.submissions.length)).toEqual([1, 1]);
}, 90_000);
