import { randomUUID } from "node:crypto";
import { dirname } from "node:path";
import { expect, test, vi } from "vitest";
import { initBudgets } from "../src/budgets/budgets.js";
import { writeRuntimeFirewallPolicy } from "../src/runtime/firewall.js";
import { defaultToolsConfig } from "../src/toolhub/toolsSchema.js";
import { initToolsConfig } from "../src/toolhub/toolhubValidators.js";
import { openSessionEventStore } from "../src/persistence/openSessionEventStore.js";
import { NativeTaskDescriptors, nativeTaskId } from "../src/studio/nativeTaskDescriptors.js";
import { actor, idle, input, pass, useStudioTasks, type StudioFactory } from "./helpers/studioTaskFixture.js";

let root: string, credentialHome: string;
const { start, rows } = useStudioTasks((workspace, home) => { root = workspace; credentialHome = home; });

async function leasedTaskFixture(createNativeTaskService?: StudioFactory) {
  const { addUser, initUsersConfig } = await import("../src/auth/authApi.js");
  const { activateStorageFixturePlan } = await import("./helpers/activateStorageFixturePlan.js");
  const password = randomUUID();
  initUsersConfig({ workspace: root, username: "operator", password });
  const other = addUser({ workspace: root, username: "colleague", password, roles: ["OWNER"] });
  const owner = { agentId: "default", principalId: "session:LOCAL_USER:" + other.userId, demo: false };
  const policy = defaultToolsConfig();
  policy.tools.allowedTools = [{ name: "fs.read", actionClass: "READ_ONLY", allow: { paths: ["./workspace/**"] } }];
  initToolsConfig(root, policy);
  initBudgets(root, "default");
  writeRuntimeFirewallPolicy({ workspace: root, mode: "observe" });
  openSessionEventStore(root, "sqlite").close();
  activateStorageFixturePlan(root, { allowStub: true });
  const startService = (factory = createNativeTaskService) => start({ workspace: root, credentialsHome: credentialHome,
    environment: { HOME: credentialHome, PATH: process.env.PATH, AMC_VAULT_PASSPHRASE: pass, AMC_TRUST_WORKSPACE: "1", AMC_DETACHED_TASKS: "1" } }, factory);
  const s = startService();
  const { scope } = await s.configuration(owner);
  expect(scope.ready, scope.message).toBe(true);
  return { owner, other, s, scope, startService };
}

async function holdRevocations() {
  const { leaseRevocationPaths } = await import("../src/leases/leaseStore.js");
  const { acquireControlFileLock } = await import("../src/lifecycle/controlFileLock.js");
  return acquireControlFileLock({ root: dirname(leaseRevocationPaths(root).file), name: "revocations" });
}

test("after a failed first launch, release ends a pending workspace lease without sending the prompt", async () => {
  const { createNativeTaskService } = await import("../src/studio/nativeTaskService.js");
  const { owner, scope, s, startService } = await leasedTaskFixture(createNativeTaskService);
  const { AMCNativeClient } = await import("../src/sdk/nativeAgentClient.js");
  const { revokedLeaseIdSet } = await import("../src/leases/leaseStore.js");
  const request = { ...input(), tools: "workspace" as const, toolsDigest: scope.digest! };
  const taskId = nativeTaskId(owner.principalId, request.clientRequestId);
  const store = new NativeTaskDescriptors(root);
  const unavailable = await holdRevocations();
  const launch = vi.spyOn(AMCNativeClient, "start").mockRejectedValueOnce(new Error("interrupted startup"));
  let pending: string;
  try {
    const failed = await s.start(owner, request);
    expect(launch).toHaveBeenCalledTimes(1);
    expect(failed).toMatchObject({ state: "failed", sessionId: null, pendingLeaseRetirement: true });
    pending = store.read(taskId)!.retiringLeaseIds![0]!;
    expect(pending).toMatch(/^lease_/);
    expect(revokedLeaseIdSet(root).has(pending)).toBe(false);
    await s.close();
    const offline = startService();
    await expect(offline.release(owner, taskId, 1, "end-permission")).rejects.toMatchObject({ code: "NATIVE_LEASE_UNREVOKED" });
    expect(store.read(taskId)!.retiringLeaseIds).toEqual([pending]);
    await offline.close();
  } finally { launch.mockRestore(); unavailable(); }
  const recovered = startService();
  expect(recovered.poll(owner, taskId).task.error).toContain("End temporary permission");
  await expect(recovered.release(actor, taskId, 1, "end-permission")).rejects.toMatchObject({ code: "NATIVE_TASK_NOT_FOUND" });
  expect(revokedLeaseIdSet(root).has(pending)).toBe(false);
  const released = await recovered.release(owner, taskId, 1, "end-permission");
  expect(released.pendingLeaseRetirement).toBeUndefined();
  expect(released.sessionId).toBeNull();
  expect(released.error ?? "").not.toMatch(/resume/i);
  expect(startService().poll(owner, taskId).task.error ?? "").not.toMatch(/resume/i);
  expect(store.read(taskId)!.retiringLeaseIds).toBeUndefined();
  expect(revokedLeaseIdSet(root).has(pending)).toBe(true);
  expect((await recovered.start(owner, request)).sessionId).toBeNull();
  expect(rows().filter(row => row.event_type === "request/header")).toHaveLength(0);
}, 90_000);

test("an interrupted resume records its provisional workspace lease and preserves the old writer ID", async () => {
  const { s, owner, revision, taskId, first, store, revoked, unavailable, startService } = await openLeasedTask();
  const { createNativeTaskService } = await import("../src/studio/nativeTaskService.js");
  const { AMCNativeClient } = await import("../src/sdk/nativeAgentClient.js");
  await s.release(owner, taskId, revision);
  await s.close();
  const interrupted = startService(createNativeTaskService);
  const unlock = await unavailable();
  const launch = vi.spyOn(AMCNativeClient, "start").mockRejectedValueOnce(new Error("interrupted handoff"));
  let provisional: string;
  try {
    const failed = await interrupted.resume(owner, taskId, revision);
    expect(failed.state).toBe("failed");
    expect(launch).toHaveBeenCalledTimes(1);
    const saved = store.read(taskId)!;
    expect(saved.leaseId).toBe(first);
    provisional = saved.retiringLeaseIds![0]!;
    expect(provisional).not.toBe(first);
    expect(revoked().has(provisional)).toBe(false);
    await interrupted.close();
  } finally { launch.mockRestore(); unlock(); }
  const restored = startService();
  const ready = await restored.resume(owner, taskId, revision);
  expect(ready.state).toBe("idle");
  expect(revoked().has(provisional)).toBe(true);
  expect(store.read(taskId)!.retiringLeaseIds).toBeUndefined();
  expect(rows(ready.sessionId).filter(row => row.event_type === "request/header")).toHaveLength(1);
}, 90_000);

async function openLeasedTask() {
  const { owner, s, scope, startService } = await leasedTaskFixture();
  const store = new NativeTaskDescriptors(root);
  const leases = await import("../src/leases/leaseStore.js");
  const { taskId } = await s.start(owner, { ...input(), tools: "workspace", toolsDigest: scope.digest! });
  const { revision } = await idle(s, taskId, owner, 45_000);
  const first = store.read(taskId)!.leaseId!;
  expect(first).toMatch(/^lease_/);
  const revoked = () => leases.revokedLeaseIdSet(root);
  expect(revoked().has(first)).toBe(false);

  // Temporarily unavailable revocation writer. Closing a runtime must report the outstanding lease.
  const unavailable = holdRevocations;
  return { s, owner, store, taskId, revision, first, revoked, unavailable, startService };
}

test("a competing resume cannot retire the live writer's workspace lease", async () => {
  const { s, owner, store, taskId, revision, first, revoked, startService, unavailable } = await openLeasedTask();
  const original = store.read(taskId)!;
  // A window showing the temporary permission from before startup must never stop an attached session.
  await expect(s.release(owner, taskId, revision, "end-permission")).rejects.toMatchObject({ code: "NATIVE_TASK_CHANGED" });
  expect(s.poll(owner, taskId).task.state).toBe("idle");
  const other = startService();
  // Even when revocation is offline, refuse before minting a second runtime lease.
  const unlock = await unavailable();
  try {
    const refused = await other.resume(owner, taskId, revision);
    expect(refused.state).toBe("failed");
    expect(refused.error).toContain("already using this task");
    expect(refused.error).not.toContain("could not be revoked");
    expect(refused.delegation).toBeNull();
  } finally { unlock(); }
  expect(store.read(taskId)).toEqual(original);
  expect(revoked().has(first)).toBe(false);
  expect(s.poll(owner, taskId).task.state).toBe("idle");
  expect((await s.verify(owner, taskId, revision)).state).toBe("closed");
  expect(revoked().has(first)).toBe(true);
  expect(s.archive(owner, taskId, revision).archived).toBe(true);
}, 120_000);

test("a failed lease supersession leaves every outstanding lease recoverable after Studio restarts", async () => {
  const { s, owner, store, taskId, revision, first, revoked, unavailable, startService } = await openLeasedTask();
  const unlock = await unavailable();
  let replacement: string;
  try {
    expect((await s.release(owner, taskId, revision)).error).toContain("could not be revoked");
    await s.close();
    const next = startService();
    const refused = await next.resume(owner, taskId, revision);
    expect(refused.state).toBe("failed");
    expect(refused.error).toContain("previous runtime");
    replacement = store.read(taskId)!.leaseId!;
    expect(replacement).not.toBe(first);
    expect(store.read(taskId)!.retiringLeaseIds).toEqual([first]);
    await next.close();
    expect(revoked().has(first)).toBe(false);
    const retry = startService();
    const stillOffline = await retry.resume(owner, taskId, revision);
    expect(stillOffline.state).toBe("failed");
    expect(stillOffline.error).toContain("could not continue");
    expect(stillOffline.delegation).toBeNull();
    expect(store.read(taskId)!.leaseId).toBe(replacement);
    await retry.close();
  } finally { unlock(); }
  const restored = startService();
  const resumed = await restored.resume(owner, taskId, revision);
  expect(resumed.error).toBeNull();
  expect(resumed.state).toBe("idle");
  expect(revoked().has(first)).toBe(true);
  expect(revoked().has(replacement)).toBe(true);
  expect(store.read(taskId)!.retiringLeaseIds).toBeUndefined();
  expect(revoked().has(store.read(taskId)!.leaseId!)).toBe(false);
  expect(rows(resumed.sessionId).filter(row => row.event_type === "request/header")).toHaveLength(1);
}, 120_000);

test("a resumed workspace task replaces an outstanding lease and cannot archive until revocation succeeds", async () => {
  const { s, owner, store, taskId, revision, first, revoked, unavailable, startService } = await openLeasedTask();
  const offline = await unavailable();
  try {
    const released = await s.release(owner, taskId, revision);
    expect(released.error).toContain("could not be revoked");
    expect(released.error).toContain("choose Resume");
  } finally { offline(); }
  await s.close();
  expect(revoked().has(first)).toBe(false);
  const next = startService();
  const resumed = await next.resume(owner, taskId, revision);
  expect(resumed.error).toBeNull();
  expect(resumed.state).toBe("idle");
  const second = store.read(taskId)!.leaseId!;
  expect(second).toMatch(/^lease_/);
  expect(second).not.toBe(first);
  expect(revoked().has(first)).toBe(true);
  expect(revoked().has(second)).toBe(false);

  const failArchive = await unavailable();
  try {
    const closed = await next.verify(owner, taskId, revision);
    expect(closed.state).toBe("closed");
    expect(closed.error).toContain("could not be revoked");
    expect(closed.error).toContain("Archive closed task");
    expect(() => next.archive(owner, taskId, revision)).toThrow("nothing was archived");
    expect(store.read(taskId)!.archivedAt).toBeUndefined();
    expect(revoked().has(second)).toBe(false);
  } finally { failArchive(); }
  await next.close();
  expect(startService().archive(owner, taskId, revision).archived).toBe(true);
  expect(revoked().has(second)).toBe(true);
}, 150_000);

test("an owner revoked while a required lease is being issued leaves a cancelled claim with no send", async () => {
  const { createNativeTaskService } = await import("../src/studio/nativeTaskService.js");
  const { owner, other, s, scope } = await leasedTaskFixture(createNativeTaskService);
  const { revokeUser } = await import("../src/auth/authApi.js");
  const leases = await import("../src/leases/delegatedLease.js");
  const { taskQueue, queueTerminal } = await import("../src/studio/taskQueueStore.js");
  const queue = taskQueue(root);
  // Coordinate revocation precisely at the lease boundary. The real issuer must still check the owner.
  const issue = leases.issueSessionLease;
  let claimed = false;
  const issuing = vi.spyOn(leases, "issueSessionLease").mockImplementationOnce(request => {
    claimed = !!request.workOrderId && queue.read(request.workOrderId)?.state === "CLAIMED";
    revokeUser({ workspace: root, username: other.username });
    return issue(request);
  });
  try {
    const accepted = await s.start(owner, { ...input(), tools: "workspace", toolsDigest: scope.digest!, detached: true });
    await expect.poll(() => {
      const head = queue.read(accepted.taskId);
      return !!head && queueTerminal(head.state);
    }, { timeout: 30_000, interval: 400 }).toBe(true);
    expect(claimed).toBe(true);
    expect(issuing).toHaveBeenCalledTimes(1);
    expect(issuing.mock.results[0]?.type).toBe("throw");
    expect(queue.read(accepted.taskId)).toMatchObject({ state: "CANCELLED", reason: "AUTHORITY_REVOKED", teardown: "not-started" });
    expect(rows().some(row => row.event_type === "request/header")).toBe(false);
  } finally { issuing.mockRestore(); }
}, 90_000);
