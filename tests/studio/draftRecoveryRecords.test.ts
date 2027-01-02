import { randomUUID } from "node:crypto";
import { join } from "node:path";
import { afterEach, expect, test, vi } from "vitest";
import { bindTrialWorker } from "../../src/acp/acpTrial.js";
import { ON_DEVICE_MODEL, onDeviceTransport } from "../../src/llm/providers/onDevice.js";
import { SessionService } from "../../src/session/sessionService.js";
import { recoverDrafts, reviewWindow, settleDraft, stopPair } from "../../src/studio/draftRecovery.js";
import { LONGEST_TIMES } from "../../src/studio/chatTimes.js";
import { NativeTaskDescriptors } from "../../src/studio/nativeTaskDescriptors.js";
import type { Entry } from "../../src/studio/nativeTaskEntry.js";
import { LiveWords } from "../../src/studio/nativeTaskLive.js";
import { trialContext } from "../../src/studio/nativeTrial.js";
import { taskQueue } from "../../src/studio/taskQueueStore.js";
import { a4Workspace } from "../a4/a4Harness.js";
import { cleanupGovernanceFixtures } from "../governor/governanceFixture.js";
import { pendingApprovedExample } from "../helpers/pendingApprovedExample.js";
import { clearAgentMarkersForTest } from "../helpers/agentMarkers.js";

const LOADED_MS = 120_000;
afterEach(() => {
  cleanupGovernanceFixtures();
  vi.unstubAllEnvs();
});

function drafts() {
  clearAgentMarkersForTest();
  const { workspace, owner } = a4Workspace({ solo: true });
  vi.stubEnv("AMC_CREDENTIALS_FILE", join(process.env.HOME!, "credentials"));
  const actor = { agentId: "default", principalId: "session:LOCAL_USER:" + owner.userId, demo: false };
  const first = pendingApprovedExample(workspace, actor), second = pendingApprovedExample(workspace, actor);
  const queue = taskQueue(workspace), descriptors = new NativeTaskDescriptors(workspace);
  const heads = queue.claimDrafts(actor.principalId, [{ ...first.request, clientRequestId: randomUUID() }, first.request, second.request],
    { level: "separate", policyDigest: "1".repeat(64), reviewDigest: "2".repeat(64) });
  const stop = vi.fn(async (_entry: Entry) => {});
  const hooks = { workspace, descriptors, active: () => undefined, stop };
  return { workspace, actor, first, second, queue, descriptors, parent: heads[0]!, child: heads[1]!, hooks };
}

test("expiry waits for both records and preserves the sealed reply alongside the draft that never ran", async () => {
  const { workspace, parent, child, first, second, hooks, descriptors, queue } = drafts();
  const settle = settleDraft(hooks);
  const deadline = parent.ts + reviewWindow;
  await recoverDrafts(workspace, settle, deadline - 1);
  await stopPair(workspace, child.taskId, settle);
  await stopPair(workspace, parent.taskId, settle, parent.ts - 1);
  expect(queue.read(parent.taskId)?.state).toBe("CLAIMED");
  const writer = new SessionService(workspace);
  writer.open({ agentId: "default", harnessVersion: "draft", compositionDigest: "1".repeat(64), policyDigest: "2".repeat(64) });
  const signed = { ...first.descriptor, sessionId: writer.sessionId };
  descriptors.lock(() => descriptors.write(signed));
  await expect(recoverDrafts(workspace, settle, deadline)).rejects.toThrow("authenticated task record");
  expect(queue.read(second.taskId)?.state).toBe("CLAIMED");
  writer.startTurn({ trigger: "user" });
  writer.recordUserMessage(first.request.prompt);
  writer.startStep();
  writer.recordAssistantBlock({ blockIndex: 0, blockKind: "text", stopReason: "end_turn", content: "A fictional draft." });
  writer.endStep({ stopReason: "end_turn", usage: null });
  writer.endTurn({ reason: "complete" });
  writer.sealTurn();
  writer.close({ reason: "done" });
  expect(await settle(child)).toMatchObject({ teardown: "sealed", complete: false });
  descriptors.lock(() => descriptors.write({ ...signed, pendingTurn: false }));
  await recoverDrafts(workspace, settle, deadline, false);
  expect(queue.read(parent.taskId)).toMatchObject({ state: "FAILED", reason: "REVIEW_EXPIRED" });
  expect(queue.read(first.taskId)).toMatchObject({ reason: "DRAFT_RECORDED", teardown: "sealed", sessionId: writer.sessionId });
  expect(queue.read(second.taskId)).toMatchObject({ reason: "DRAFT_NOT_STARTED", teardown: "not-started" });
}, LOADED_MS);

test("an active worker needs the same signed review and confirmed shutdown before either draft is stopped", async () => {
  const { workspace, hooks, first, second, queue, descriptors, parent, child } = drafts();
  const entry: Entry = { descriptor: first.descriptor, state: "verifying", work: Promise.resolve(), error: null,
    live: new LiveWords(), times: LONGEST_TIMES, runtimeStartedAt: 0, projectionAt: 0, touchedAt: 0, verification: "not-verified",
    startupCancelled: false, startupAbort: new AbortController() };
  const settle = settleDraft({ ...hooks, active: id => id === first.taskId ? entry : undefined });
  const refused = "authenticated task record";
  await expect(settle(child)).rejects.toThrow(refused);
  descriptors.lock(() => descriptors.write({ ...first.descriptor, trial: undefined, dispatchSession: undefined }));
  await expect(settle(child)).rejects.toThrow(refused);
  descriptors.lock(() => descriptors.write(first.descriptor));
  entry.descriptor = second.descriptor;
  await expect(settle(child)).rejects.toThrow(refused);
  entry.descriptor = { ...first.descriptor, trial: second.descriptor.trial };
  await expect(settle(child)).rejects.toThrow(refused);
  expect(hooks.stop).not.toHaveBeenCalled();
  entry.descriptor = first.descriptor;
  await expect(stopPair(workspace, parent.taskId, settle)).rejects.toThrow(refused);
  expect(hooks.stop).toHaveBeenCalledOnce();
  entry.work = undefined;
  entry.processCleanupConfirmed = false;
  await expect(settle(child)).rejects.toThrow(refused);
  expect(queue.read(child.taskId)?.state).toBe("CLAIMED");
  entry.processCleanupConfirmed = true;
  await stopPair(workspace, parent.taskId, settle);
  expect(queue.read(parent.taskId)?.reason).toBe("DRAFT_FAILED");
}, LOADED_MS);

test("a reviewed worker checks the signed prompt again at the transport boundary and refuses replay", async () => {
  const { workspace, actor, first, descriptors } = drafts();
  const { descriptor, request, trial } = first;
  const { systemPrompt } = trialContext(workspace, actor.agentId, request.provider);
  const review = { initiator: actor.principalId.slice(8), provider: request.provider, model: request.model, systemPrompt, digest: trial.binding.reviewDigest };
  const guard = bindTrialWorker(workspace, descriptors, descriptor, review);
  const id = randomUUID();
  guard.open(id);
  expect(() => guard.open(id)).toThrow("pending reviewed");
  const pending = { ...descriptor, sessionId: id };
  descriptors.lock(() => descriptors.write(pending));
  expect(() => guard.prompt(id, "other")).toThrow("pending reviewed");
  guard.prompt(id, request.prompt);
  const other = vi.fn(async () => { throw new Error("Unexpected transport"); });
  expect(() => guard.transport(id, other)).toThrow("pending reviewed");
  const send = guard.transport(id, onDeviceTransport);
  const post = (text: string) => send({ url: "http://ondevice.invalid/v1/chat/completions", method: "POST", headers: {},
    body: Buffer.from(JSON.stringify({ model: ON_DEVICE_MODEL, stream: true, max_tokens: 1024, stream_options: { include_usage: true },
      messages: [{ role: "system", content: systemPrompt }, { role: "user", content: text }] })) });
  await expect(post("changed")).rejects.toThrow("pending reviewed");
  await expect(post(request.prompt)).rejects.toThrow(); // No approved project exists in this workspace.
  expect(() => guard.dispatch(id)).toThrow("pending reviewed");
  expect(other).not.toHaveBeenCalled();
}, LOADED_MS);

test("runtime reservations release after a stale record, and a stopped pre-session draft leaves the active list", () => {
  const { descriptors, first } = drafts();
  const { descriptor } = first;
  expect(() => descriptors.claimLeasedRuntime(descriptor)).toThrow("disappeared");
  descriptors.lock(() => descriptors.write(descriptor));
  const stopped = { ...descriptor, pendingTurn: false };
  expect(() => descriptors.claimLeasedRuntime(stopped)).toThrow("changed before");
  const release = descriptors.claimLeasedRuntime(descriptor);
  try {
    expect(() => descriptors.claimLeasedRuntime(descriptor)).toThrow("already using");
  } finally { release(); }
  descriptors.lock(() => descriptors.write(stopped));
  expect(descriptors.list()).toHaveLength(0);
  expect(descriptors.list(true).map(item => item.taskId)).toEqual([descriptor.taskId]);
}, LOADED_MS);
