import { createHash, randomUUID } from "node:crypto";
import fs, { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, symlinkSync, writeFileSync, type PathLike, type StatSyncOptions } from "node:fs";
import { syncBuiltinESMExports } from "node:module";
import { spawn } from "node:child_process";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { pathToFileURL } from "node:url";
import { afterEach, beforeAll, beforeEach, expect, test, vi } from "vitest";
import { initWorkspace } from "../src/workspace.js";
import { lockVault } from "../src/vault/vault.js";
import { budgetsPath, initBudgets, loadBudgetsConfig, signBudgetsConfig } from "../src/budgets/budgets.js";
import YAML from "yaml";
import { initApprovalPolicy } from "../src/approvals/approvalPolicyEngine.js";
import { writeRuntimeFirewallPolicy } from "../src/runtime/firewall.js";
import { defaultToolsConfig } from "../src/toolhub/toolsSchema.js";
import { initToolsConfig } from "../src/toolhub/toolhubValidators.js";
import { openLedger } from "../src/ledger/ledger.js";
import { openSessionEventStore } from "../src/persistence/openSessionEventStore.js";
import { loadSessionEventHistory } from "../src/sdk/nativeAgentClient.js";
import { extractEnvelope } from "../src/session/sessionTypes.js";
import { trialReview, trialContext } from "../src/studio/nativeTrial.js";
import { NativeTaskDescriptors, nativeTaskId } from "../src/studio/nativeTaskDescriptors.js";
import type { NativeTaskActor, NativeTaskService, NativeTaskStart, NativeTaskView } from "../src/studio/nativeTaskTypes.js";

// Exercise the actual built SDK's own compiled CLI path, as an installed server does.
let createService: typeof import("../src/studio/nativeTaskService.js").createNativeTaskService;
beforeAll(async () => {
  const file = resolve("dist/studio/nativeTaskService.js");
  if (!existsSync(file)) throw new Error("Build the coordinated candidate before native Studio process tests.");
  const built = await import(pathToFileURL(file).href) as typeof import("../src/studio/nativeTaskService.js");
  createService = built.createNativeTaskService;
}, 60_000); // importing the built module can outlast the 10 s default on a loaded host
let root: string, credentialHome: string, prior: string | undefined;
const services: NativeTaskService[] = [];
const actor: NativeTaskActor = { principalId: "studio-test:owner", agentId: "default", demo: true };
const pass = "synthetic-studio-service-vault";
beforeEach(() => {
  prior = process.env.AMC_VAULT_PASSPHRASE; process.env.AMC_VAULT_PASSPHRASE = pass;
  root = mkdtempSync(join(tmpdir(), "amc-studio-service-"));
  // The operator home (also HOME, so ~/.amc/control-checkpoints) stays OUTSIDE the
  // governed workspace, as an installed operator's does (P0-57).
  credentialHome = mkdtempSync(join(tmpdir(), "amc-studio-operator-home-"));
  initWorkspace({ workspacePath: root, trustBoundaryMode: "isolated" });
});
afterEach(async () => {
  const outcomes = await Promise.allSettled(services.splice(0).map(service => service.close()));
  lockVault(root); rmSync(root, { recursive: true, force: true }); rmSync(credentialHome, { recursive: true, force: true });
  if (prior === undefined) delete process.env.AMC_VAULT_PASSPHRASE; else process.env.AMC_VAULT_PASSPHRASE = prior;
  expect(outcomes.filter(outcome => outcome.status === "rejected")).toEqual([]);
});
function service(workspace = root, extraEnvironment: Record<string, string> = {}): NativeTaskService {
  const value = createService({ workspace, credentialsHome: credentialHome, credentialsFile: join(credentialHome, ".credentials.yaml"),
    // The workspace was initialised under the test runner's AMC home; Studio's credentials home never committed its keys, so the operator consents (SH-SANDBOX-07).
    environment: { HOME: credentialHome, PATH: process.env.PATH, AMC_VAULT_PASSPHRASE: pass, AMC_TRUST_WORKSPACE: "1", ...extraEnvironment } });
  services.push(value); return value;
}
function input(prompt = "Record this synthetic native Studio turn."): NativeTaskStart {
  return { agentId: "default", clientRequestId: randomUUID(), provider: "stub", tools: "none", prompt, maxSteps: 2, maxTokens: 64 };
}

test("Studio offers local and hosted Chat Completions routes without sharing keys with the demo or the browser", async () => {
  const s = service(root, { GROQ_API_KEY: "synthetic-key-for-studio" });
  const setup = await s.configuration({ ...actor, demo: false });
  for (const id of ["lmstudio", "vllm", "llamacpp"]) {
    expect(setup.providers).toContainEqual(expect.objectContaining({ id, local: true, credential: null, model: "required" }));
  }
  expect(setup.providers).toContainEqual(expect.objectContaining({ id: "groq", local: false,
    credential: { ref: "GROQ_API_KEY", configured: true, source: "env" } }));
  expect(JSON.stringify(setup)).not.toContain("synthetic-key-for-studio");
  expect((await s.configuration(actor)).providers.map(p => p.id)).toEqual(["stub"]);
});

async function recordedTools(id: string | null) {
  const { readEventPayload } = await import("../src/session/eventPayload.js");
  const { parseToolSchemas } = await import("../src/llm/request/requestSources.js");
  const { parseRequestHeaderMeta } = await import("../src/session/requestHeaderMeta.js");
  const events = rows(id);
  return events.filter(item => item.event_type === "request/header").map(header => {
    const item = parseRequestHeaderMeta(header.meta_json);
    const row = events.find(e => e.event_type === "request/tools" && e.id === item?.toolSchemaEventId);
    if (!row) throw new Error("Missing requested tool list");
    expect(row.writer_sig).not.toBe("unsigned");
    expect(row.payload_sha256).toBe(item?.toolSchemaSha256);
    const raw = readEventPayload(root, row, { maxBytes: 4_000_000 });
    if (raw.status !== "ok") throw new Error("Missing request tools");
    return parseToolSchemas(raw.bytes)?.map(tool => tool.name);
  });
}

test("Studio offers a signed read-only subset without advertising unknown or misclassified tools", async () => {
  const config = defaultToolsConfig();
  config.tools.allowedTools = config.tools.allowedTools.filter(tool => ["fs.read", "glob", "grep"].includes(tool.name));
  config.tools.allowedTools.push({ name: "fs.write", actionClass: "READ_ONLY" }, { name: "unknown.tool", actionClass: "READ_ONLY" },
    { name: "plan_exit", actionClass: "READ_ONLY" }, { name: "ask_user", actionClass: "READ_ONLY" },
    { name: "web_search", actionClass: "NETWORK_EXTERNAL" }, { name: "get_goal", actionClass: "READ_ONLY" });
  initToolsConfig(root, config);
  initBudgets(root, "default"); initApprovalPolicy(root);
  writeRuntimeFirewallPolicy({ workspace: root, mode: "observe" });
  const s = service();
  const setup = await s.configuration({ ...actor, demo: false });
  expect(setup.scope.ready).toBe(true);
  expect(setup.scope.tools.map(tool => tool.name).sort()).toEqual(["fs.read", "glob", "grep"]);
  expect(setup.scope.message).toContain("Read-only tools are available");
  expect(setup.scope.message).toContain("WRITE_HIGH approval quorum");
  expect(setup.scope.approvalRequired).toBe(true);
  const demonstration = await s.configuration(actor);
  expect(demonstration.scope.ready).toBe(false);

  // The normal Studio request supplies the signed policy digest without a list of names.
  const owner = { ...actor, demo: false };
  const request = { ...input(), tools: "workspace" as const, toolsDigest: setup.scope.digest! };
  const first = await s.start(owner, request);
  const displayed = setup.scope.tools.map(tool => tool.name).sort();
  const current = () => s.poll(owner, first.taskId).task;
  await expect.poll(() => {
    const sessionId = current().sessionId;
    return !!sessionId && rows(sessionId).some(event => event.event_type === "request/header");
  }, { timeout: 25_000, interval: 250 }).toBe(true);
  const task = current();
  expect((await recordedTools(task.sessionId))[0]?.sort()).toEqual(displayed);
  expect(task.toolNames?.slice().sort()).toEqual(displayed);
  expect((await s.start(owner, request)).taskId).toBe(first.taskId);
  if (task.state === "running") s.cancel(owner, task.taskId, task.revision);

  config.tools.allowedTools = [{ name: "fs.write", actionClass: "READ_ONLY" }];
  initToolsConfig(root, config);
  const incompatible = await s.configuration({ ...actor, demo: false });
  expect(incompatible.scope.ready).toBe(false);
  expect(incompatible.scope.tools).toEqual([]);
}, 60_000);
function rows(sessionId?: string | null) {
  const ledger = openLedger(root, { readonly: true });
  try { return ledger.getAllEvents().filter(row => !sessionId || row.session_id === sessionId); } finally { ledger.close(); }
}
async function idle(s: NativeTaskService, id: string, who = actor): Promise<NativeTaskView> {
  const deadline = Date.now() + 25_000;
  for (;;) {
    const current = s.poll(who, id).task;
    if (current.state === "idle" || current.state === "failed") { expect(current.error).toBeNull(); expect(current.state).toBe("idle"); return current; }
    if (Date.now() >= deadline) throw new Error("Native Studio task did not settle before the fixture deadline.");
    await new Promise(done => setTimeout(done, 50));
  }
}

async function leasedTaskFixture(createNativeTaskService = createService) {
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
  const startService = (factory = createNativeTaskService) => {
    const s = factory({ workspace: root, credentialsHome: credentialHome,
      environment: { HOME: credentialHome, PATH: process.env.PATH, AMC_VAULT_PASSPHRASE: pass, AMC_TRUST_WORKSPACE: "1", AMC_DETACHED_TASKS: "1" } });
    services.push(s);
    return s;
  };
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
  const { revision } = await idle(s, taskId, owner);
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
}, 90_000);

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
}, 90_000);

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

test("Studio refuses invalid tool choices before starting or signing a task", async () => {
  const policy = defaultToolsConfig();
  policy.tools.allowedTools = [{ name: "fs.read", actionClass: "READ_ONLY" }];
  initToolsConfig(root, policy);
  initBudgets(root, "default"); initApprovalPolicy(root);
  writeRuntimeFirewallPolicy({ workspace: root, mode: "observe" });
  const owner = { ...actor, demo: false };
  const s = service();
  const { scope } = await s.configuration(owner);
  expect(scope.ready).toBe(true);
  const selection = { ...input(), tools: "workspace" as const, toolsDigest: scope.digest!, toolNames: ["fs.read"] };
  for (const invalid of [{ ...input(), toolNames: ["fs.read"] }, { ...selection, toolNames: [] },
    { ...selection, toolNames: ["fs.read", "fs.read"] }, { ...selection, toolNames: [""] }, { ...selection, detached: true as const }])
    await expect(s.start(owner, invalid)).rejects.toMatchObject({ code: "NATIVE_INPUT_INVALID" });
  for (const stale of [{ ...selection, toolNames: ["fs.write"] }, { ...selection, toolNames: ["fs.read", "fs.write"] },
    { ...selection, toolsDigest: "0".repeat(64) }])
    await expect(s.start(owner, stale)).rejects.toMatchObject({ code: "NATIVE_SCOPE_CHANGED" });
  expect(s.list(owner)).toEqual([]);
  expect(rows().filter(row => row.event_type === "request/header")).toHaveLength(0);
}, 30_000);

test("a checked tool selection narrows the actual model request, including restart and fork", async () => {
  const policy = defaultToolsConfig();
  policy.tools.allowedTools = [
    { name: "fs.read", actionClass: "READ_ONLY", allow: { paths: ["./workspace/**"] } },
    { name: "glob", actionClass: "READ_ONLY", allow: { paths: ["./workspace/**"] } },
    { name: "fs.write", actionClass: "WRITE_LOW", allow: { paths: ["./workspace/**"] } }
  ];
  initToolsConfig(root, policy);
  initBudgets(root, "default"); initApprovalPolicy(root);
  writeRuntimeFirewallPolicy({ workspace: root, mode: "observe" });
  const owner = { ...actor, demo: false };
  const s = service();
  const { scope } = await s.configuration(owner);
  expect(scope.ready).toBe(true);
  expect(scope.tools.map(t => t.name).sort()).toEqual(["fs.read", "fs.write", "glob"]);
  const selected = ["fs.read"];
  const request = { ...input(), tools: "workspace" as const, toolsDigest: scope.digest!, toolNames: selected };
  const starting = s.start(owner, request);
  selected.push("fs.write");
  const task = await starting;
  const first = await idle(s, task.taskId, owner);
  expect(first.toolNames).toEqual(["fs.read"]);
  expect(await recordedTools(first.sessionId)).toEqual([["fs.read"]]);
  await expect(s.start(owner, request)).rejects.toMatchObject({ code: "NATIVE_REQUEST_CONFLICT" });
  await s.release(owner, task.taskId, first.revision);
  await s.close();
  const next = service();
  const resumed = await next.resume(owner, task.taskId, first.revision);
  expect(resumed.toolNames).toEqual(["fs.read"]);
  await next.turn(owner, task.taskId, { clientRequestId: randomUUID(), expectedRevision: resumed.revision, prompt: "One more fictional request." });
  const after = await idle(next, task.taskId, owner);
  expect(await recordedTools(after.sessionId)).toEqual([["fs.read"], ["fs.read"]]);
  const child = await next.fork(owner, task.taskId, { clientRequestId: randomUUID(), expectedRevision: after.revision });
  expect(child.toolNames).toEqual(["fs.read"]);
  await next.turn(owner, child.taskId, { clientRequestId: randomUUID(), expectedRevision: child.revision, prompt: "A third fictional request." });
  expect((await recordedTools((await idle(next, child.taskId, owner)).sessionId)).flat()).toEqual(["fs.read"]);
  expect((await next.configuration(owner)).scope.tools).toEqual(scope.tools);
}, 120_000);

test.each(["sqlite", "jsonl"] as const)("Studio resume reports unrelated orphan sessions on %s", async backend => {
  openSessionEventStore(root, backend).close();
  const s = service();
  const started = await s.start(actor, input());
  const completed = await idle(s, started.taskId);
  const released = await s.release(actor, completed.taskId, completed.revision);
  expect(released.canResume).toBe(true);
  expect(released.orphanSessions).toBeUndefined();

  // Simulate interruption between writing the start record and the first signed event.
  const orphan = "studio-expired-start";
  const store = openSessionEventStore(root, backend);
  const clock = vi.spyOn(Date, "now").mockReturnValue(1);
  try {
    store.startSession({ sessionId: orphan, runtime: "unknown", binaryPath: "test-fixture", binarySha256: "0".repeat(64) });
  } finally {
    clock.mockRestore();
    store.close();
  }

  const resumed = await s.resume(actor, released.taskId, released.revision);
  expect(resumed.error).toBeNull();
  expect(resumed).toMatchObject({ state: "idle", sessionId: released.sessionId, taskId: released.taskId,
    orphanSessions: { count: 1, sessionIds: [orphan] } });
  expect(resumed.workspaceWarning).toBe("1 session in this workspace failed its checks. Run amc session verify --orphans to list them.");
}, 90_000);

test("real stub turns are committed once, survive release/restart/resume and cold verify", async () => {
  const s = service(), request = input("Synthetic first native Studio turn.");
  const [first] = await Promise.all([s.start(actor, request), s.start(actor, request)]);
  let task = await idle(s, first.taskId);
  expect(task.sessionId).toBeTruthy();
  const sessionId = task.sessionId!;
  expect(rows(sessionId).filter(row => row.event_type === "request/header")).toHaveLength(1);
  const firstPoll = s.poll(actor, task.taskId);
  expect(firstPoll.events.some(event => event.kind === "user" && event.text === request.prompt)).toBe(true);
  expect(firstPoll.events.some(event => event.kind === "assistant" && event.text === "These words are prepared. No AI read yours.\n\nConnect an AI, and its own answer stands here. AMC records it, and says which AI wrote it.\n\nYou wrote: " + request.prompt)).toBe(true);
  expect(firstPoll.events.every(event => event.evidence === "committed")).toBe(true);
  expect(s.poll(actor, task.taskId, firstPoll.task.nextCursor).events).toEqual([]);
  const turn = { clientRequestId: randomUUID(), expectedRevision: 1, prompt: "Synthetic second native Studio turn." };
  await s.turn(actor, task.taskId, turn); await s.turn(actor, task.taskId, turn);
  task = await idle(s, task.taskId);
  expect(task.revision).toBe(2);
  expect(rows(sessionId).filter(row => row.event_type === "request/header")).toHaveLength(2);
  await expect(s.turn(actor, task.taskId, { ...turn, prompt: "different" })).rejects.toMatchObject({ code: "NATIVE_REQUEST_CONFLICT" });
  expect(() => s.cancel(actor, task.taskId, 1)).toThrow("revision changed");
  await expect(s.release(actor, task.taskId, 1)).rejects.toMatchObject({ code: "NATIVE_STALE_REVISION" });
  await expect(s.verify(actor, task.taskId, 1)).rejects.toMatchObject({ code: "NATIVE_STALE_REVISION" });
  task = await s.release(actor, task.taskId, 2); expect(task.canResume).toBe(true);
  await s.close();
  const restarted = service();
  expect(restarted.list(actor).find(row => row.taskId === task.taskId)?.clientRequestId).toBe(request.clientRequestId);
  const replay = await restarted.start(actor, request);
  expect(replay.sessionId).toBe(sessionId); expect(replay.revision).toBe(2);
  expect(rows(sessionId).filter(row => row.event_type === "request/header")).toHaveLength(2);
  task = await restarted.resume(actor, task.taskId, 2); expect(task.state).toBe("idle"); expect(task.sessionId).toBe(sessionId);
  await restarted.turn(actor, task.taskId, { clientRequestId: randomUUID(), expectedRevision: 2, prompt: "Synthetic resumed turn." });
  task = await idle(restarted, task.taskId); expect(task.revision).toBe(3);
  await restarted.release(actor, task.taskId, 3);
  const verified = await restarted.verify(actor, task.taskId, 3);
  // Release is a resumable writer handoff and never seals the session (the resume above depends on that). Studio verifies
  // only a closed, sealed target (P0-14, 8c4bc10ec), so a released session is reported as not finalized, never verified.
  expect(verified).toMatchObject({ verification: "failed", verificationScope: null, error: expect.stringContaining("not closed and sealed, so it is not finalized") });
  const recorded = rows(sessionId);
  expect(recorded.filter(row => row.event_type === "request/header")).toHaveLength(3);
  expect(recorded.every(row => row.writer_sig !== "unsigned" && extractEnvelope(row.meta_json)?.sessionId === sessionId)).toBe(true);
  expect(recorded.some(row => row.event_type === "session/release")).toBe(true);
  expect(readFileSync(join(root, ".amc", "studio-native-tasks", `${task.taskId}.json`), "utf8")).not.toContain(request.prompt);
}, 90_000);

test("200 KB of words reach the program of a chat word for word, and the record gives them back after a restart", async () => {
  const s = service(), long = "Zeile für Zeile, \"wörtlich\".\n".repeat(6_500).trim(), sent = input(long);
  expect(Buffer.byteLength(long, "utf8")).toBeGreaterThan(200_000);
  const words = (at: NativeTaskService, id: string) => at.poll(actor, id).events.filter(event => event.kind === "user").map(event => event.text === long);
  let task = await idle(s, (await s.start(actor, sent)).taskId);
  expect(words(s, task.taskId)).toEqual([true]);
  await s.turn(actor, task.taskId, { clientRequestId: randomUUID(), expectedRevision: 1, prompt: long });
  task = await idle(s, task.taskId);
  await s.release(actor, task.taskId, 2); await s.close();
  const restarted = service();
  task = await restarted.resume(actor, task.taskId, 2);
  expect([task.state, words(restarted, task.taskId)]).toEqual(["idle", [true, true]]);
  expect(readFileSync(join(root, ".amc", "studio-native-tasks", `${task.taskId}.json`), "utf8")).not.toContain("Zeile");
}, 90_000);

test("owner/selected-agent/demo and stale submission boundaries refuse without extra native requests", async () => {
  const s = service(), request = input();
  const task = await s.start(actor, request); await idle(s, task.taskId);
  const other = { ...actor, principalId: "studio-test:other" }, otherAgent = { ...actor, agentId: "different" };
  expect(s.list(other)).toEqual([]);
  expect(() => s.poll(other, task.taskId)).toThrow("not found");
  expect(() => s.poll(otherAgent, task.taskId)).toThrow("not found");
  await expect(s.start(actor, { ...input(), provider: "openai", model: "not-contacted" })).rejects.toMatchObject({ code: "NATIVE_SCOPE_REFUSED" });
  await expect(s.start(actor, { ...input(), tools: "workspace", toolsDigest: "a".repeat(64) })).rejects.toMatchObject({ code: "NATIVE_SCOPE_REFUSED" });
  // Revision 0 is now refused by the request schema before any revision comparison; a valid-but-wrong revision exercises the stale boundary.
  await expect(s.turn(actor, task.taskId, { clientRequestId: randomUUID(), expectedRevision: 7, prompt: "stale" })).rejects.toMatchObject({ code: "NATIVE_STALE_REVISION" });
  expect(rows(task.sessionId).filter(row => row.event_type === "request/header")).toHaveLength(1);
  await s.release(actor, task.taskId, 1);
}, 60_000);

test("cancel during initial preparation prevents the original prompt from later dispatching", async () => {
  const s = service(), request = input(), taskId = nativeTaskId(actor.principalId, request.clientRequestId);
  const starting = s.start(actor, request);
  const cancelled = s.cancel(actor, taskId, 1);
  expect(["releasing", "released", "failed"]).toContain(cancelled.state);
  const settled = await starting;
  expect(settled.state).not.toBe("running");
  expect(rows().filter(row => row.event_type === "request/header")).toHaveLength(0);
  const repeated = await s.start(actor, request); expect(repeated.taskId).toBe(taskId);
  expect(rows().filter(row => row.event_type === "request/header")).toHaveLength(0);
}, 30_000);

test("a stale non-owning observer recovers the exact lost follow-up acknowledgement without dispatching it again", async () => {
  const writer = service(), observer = service(), first = await writer.start(actor, input());
  let task = await idle(writer, first.taskId);
  expect(observer.poll(actor, task.taskId).task.revision).toBe(1);
  const original = { clientRequestId: randomUUID(), expectedRevision: 1, prompt: "Exact lost-ack follow-up." };
  await writer.turn(actor, task.taskId, original); task = await idle(writer, task.taskId);
  await writer.release(actor, task.taskId, 2);
  const before = rows(task.sessionId);
  expect(before.filter(row => row.event_type === "request/header")).toHaveLength(2);
  const acknowledged = await observer.turn(actor, task.taskId, original);
  expect(acknowledged).toMatchObject({ revision: 2, lastClientRequestId: original.clientRequestId, sessionId: task.sessionId, state: "released" });
  expect(observer.poll(actor, task.taskId).task.revision).toBe(2);
  await expect(observer.turn(actor, task.taskId, { ...original, prompt: "edited draft stays local" })).rejects.toMatchObject({ code: "NATIVE_REQUEST_CONFLICT" });
  expect(() => observer.cancel(actor, task.taskId, 1)).toThrow("revision changed");
  expect(rows(task.sessionId)).toEqual(before);
}, 60_000);

test("JSONL managed task cold inspection, verification and archive retain actual history and create deduplication", async () => {
  openSessionEventStore(root, "jsonl").close();
  const first = service(), request = input("JSONL managed archive evidence.");
  let task = await first.start(actor, request); task = await idle(first, task.taskId);
  task = await first.verify(actor, task.taskId, task.revision);
  expect(task).toMatchObject({ state: "closed", verification: "failed", error: expect.stringContaining("NOT PINNED: the recorded evidence is internally consistent") });
  await first.close();
  const before = loadSessionEventHistory({ workspace: root, sessionId: task.sessionId!, requireSealed: true });
  expect(before.backend).toBe("jsonl");
  expect(before.events.filter(row => row.event_type === "request/header")).toHaveLength(1);
  const restarted = service();
  expect(restarted.poll(actor, task.taskId).events.some(event => event.kind === "user" && event.text === request.prompt)).toBe(true);
  expect(restarted.archive(actor, task.taskId, task.revision).archived).toBe(true);
  expect((await restarted.start(actor, request)).archived).toBe(true);
  expect(await restarted.verify(actor, task.taskId, task.revision)).toMatchObject({ verification: "failed", error: expect.stringContaining("NOT PINNED: the recorded evidence is internally consistent") });
  expect(loadSessionEventHistory({ workspace: root, sessionId: task.sessionId! }).events).toEqual(before.events);
  expect(rows(task.sessionId).filter(row => row.event_type === "request/header")).toHaveLength(0);
}, 60_000);

test("a turn AMC's own budget refused says so instead of a generic failure, and names no provider quota (P0-59)", async () => {
  const config = loadBudgetsConfig(root); config.budgets.perAgent.default!.daily.maxLlmRequests = 1;
  writeFileSync(budgetsPath(root), YAML.stringify(config)); signBudgetsConfig(root);
  const s = service();
  const task = await idle(s, (await s.start(actor, input("Synthetic budget turn one."))).taskId);
  await s.turn(actor, task.taskId, { clientRequestId: randomUUID(), expectedRevision: 1, prompt: "Synthetic budget turn two." });
  const deadline = Date.now() + 25_000;
  let current = s.poll(actor, task.taskId).task;
  while (current.state === "running" && Date.now() < deadline) { await new Promise(done => setTimeout(done, 50)); current = s.poll(actor, task.taskId).task; }
  expect(current.state).toBe("failed");
  expect(current.error).toContain("AMC's signed budget for this agent refused the model request before sending it.");
  expect(current.error).not.toMatch(/provider reported|quota/i);
  expect(rows(task.sessionId).filter(row => row.event_type === "request/header")).toHaveLength(2);
  // 2026-11-19: the words were kept in memory only, so a Studio restart lost them. A fresh service over the same store reads them again.
  await s.close();
  const restarted = service();
  expect(restarted.poll(actor, task.taskId).task.error).toBe(current.error);
  // Review 2026-11-19: an explicit resume clears the kept refusal, as it clears the words in memory, so a later restart does not bring it back.
  expect((await restarted.resume(actor, task.taskId, 2)).error).toBeNull();
  await restarted.close();
  expect(service().poll(actor, task.taskId).task.error).toBeNull();
});

// P0-62: a writer still appending while Studio reads. Every append moves the ledger file's identity, and the history
// reader refuses a read whose files moved (CHANGED). `move(reads)` makes the next reads see a new identity on each lstat,
// deterministically, as they would while a writer is still appending; `appendAfterClose(taskId, write)` performs a real
// append as the first whole read (four lstats) after the close of that task ends, so that read passes and the next one differs.
function movingLedger(ledger: string) {
  const real = fs.lstatSync; let calls = 0, bump = 0, reads = 0, closing: string | undefined, write: (() => void) | undefined;
  fs.lstatSync = ((path: PathLike, options?: StatSyncOptions) => {
    const stats = real(path, options as never);
    if (String(path) !== ledger || !stats) return stats;
    if (write && new NativeTaskDescriptors(root).read(closing!)?.closed && ++reads === 4) { const append = write; write = undefined; append(); }
    if (calls <= 0) return stats;
    calls--;
    return Object.assign(Object.create(Object.getPrototypeOf(stats)), stats, { mtimeMs: stats.mtimeMs + ++bump });
  }) as typeof fs.lstatSync;
  syncBuiltinESMExports();
  return { move(reads: number) { calls = 4 * reads; }, get pending() { return calls; },
    appendAfterClose(taskId: string, append: () => void) { closing = taskId; reads = 0; write = append; }, get appended() { return write === undefined && closing !== undefined; },
    restore() { fs.lstatSync = real; syncBuiltinESMExports(); } };
}
test("a writer still appending neither fails the turn nor hides authenticated history; Studio waits for it to settle (P0-62)", async () => {
  const s = service();
  const task = await idle(s, (await s.start(actor, input("Synthetic settle turn one."))).taskId);
  const ledger = movingLedger(join(fs.realpathSync(root), ".amc", "evidence.sqlite"));
  try {
    ledger.move(3); // the read after the turn's result meets a moving store three times, then it holds still
    await s.turn(actor, task.taskId, { clientRequestId: randomUUID(), expectedRevision: 1, prompt: "Synthetic settle turn two." });
    const settled = await idle(s, task.taskId);
    expect(ledger.pending, "the post-turn reads met the moving store").toBe(0);
    expect(settled.revision).toBe(2);
    expect(rows(task.sessionId).filter(row => row.event_type === "turn/end")).toHaveLength(2);
    await new Promise(done => setTimeout(done, 300));
    ledger.move(1);
    const shown = s.poll(actor, task.taskId).task;
    expect(shown.history.status, "a moving store is not unavailable evidence").toBe("authenticated");
    expect(shown).toMatchObject({ state: "idle", error: null });
  } finally { ledger.restore(); }
});

test("a concurrent writer at close cannot leave an apparently closed task with an open signed descriptor", async () => {
  const s = service();
  const task = await idle(s, (await s.start(actor, input("Prepare the reviewed text."))).taskId);
  const ledger = movingLedger(join(fs.realpathSync(root), ".amc", "evidence.sqlite"));
  try {
    ledger.move(2);
    const result = await s.verify(actor, task.taskId, 1);
    expect(ledger.pending).toBe(0);
    expect(result.state).toBe("closed");
    expect(new NativeTaskDescriptors(root).read(task.taskId)).toMatchObject({ closed: true, pendingTurn: false });
  } finally { ledger.restore(); }
});

/** A real append by another writer: a sealed audit session in the same workspace ledger. */
function appendForeignSession(workspace: string): void {
  const ledger = openLedger(workspace), sessionId = `p062-writer-${randomUUID()}`;
  try {
    ledger.startSession({ sessionId, runtime: "amc", binaryPath: "p062-fixture-writer", binarySha256: "0".repeat(64) });
    ledger.appendEvidence({ sessionId, runtime: "amc", eventType: "audit", payload: "{}", payloadExt: "json", meta: { auditType: "P062_FIXTURE_WRITER" } });
    ledger.sealSession(sessionId);
  } finally { ledger.close(); }
}
test("a writer appending between Studio's pre-verify read and the verifier makes verification fail, not pass (P0-62 review)", async () => {
  const monitor = createHash("sha256").update(readFileSync(join(root, ".amc", "keys", "monitor_ed25519.pub"))).digest("hex");
  const s = service(root, { AMC_EXPECTED_MONITOR_FINGERPRINT: monitor });
  const clean = await idle(s, (await s.start(actor, input("Synthetic pinned verify."))).taskId);
  expect((await s.verify(actor, clean.taskId, 1)).verification, "control: the same flow verifies when nothing moves").toMatch(/^(externally-anchored|anchored-prefix)$/);
  const task = await idle(s, (await s.start(actor, input("Synthetic moved verify."))).taskId);
  const ledger = movingLedger(join(fs.realpathSync(root), ".amc", "evidence.sqlite"));
  try {
    // The close repeats its reads until the store holds still, so their number depends on the machine. The first read
    // after it is the pre-verify head: append as that read finishes.
    ledger.appendAfterClose(task.taskId, () => appendForeignSession(root));
    const verified = await s.verify(actor, task.taskId, 1);
    expect(ledger.appended).toBe(true);
    expect(verified).toMatchObject({ verification: "failed", error: expect.stringContaining("Recorded history changed during verification") });
    expect((await import("../scripts/deploy/governed-turn-probe.mjs")).probeCanRefresh(verified)).toBe(true);
  } finally { ledger.restore(); }
});
test("a later ledger append withdraws the pin instruction while preserving a failed verdict", async () => {
  const s = service();
  const task = await idle(s, (await s.start(actor, input("Synthetic unpinned verify."))).taskId);
  const checked = await s.verify(actor, task.taskId, task.revision);
  expect(checked).toMatchObject({ verification: "failed", verificationReason: "MONITOR_PIN_REQUIRED", error: expect.stringContaining("pin-monitor") });
  appendForeignSession(root);
  const view = s.poll(actor, task.taskId).task;
  expect(view.verification).toBe("failed");
  expect(view.verificationReason).toBeUndefined();
  expect(view.error).not.toMatch(/NOT PINNED:|pin-monitor/);
  expect(view.error).toMatch(/verify/i);
});


test("a NOT PINNED verdict read while a writer appended also says history changed, so it is not shown as only waiting for the pin", async () => {
  const s = service();
  const task = await idle(s, (await s.start(actor, input("Synthetic moved unpinned verify."))).taskId);
  const ledger = movingLedger(join(fs.realpathSync(root), ".amc", "evidence.sqlite"));
  try {
    ledger.appendAfterClose(task.taskId, () => appendForeignSession(root));
    const verified = await s.verify(actor, task.taskId, 1);
    expect(ledger.appended).toBe(true);
    expect(verified.verification).toBe("failed");
    expect(verified.verificationReason).toBeUndefined();
    expect(verified.error).not.toMatch(/NOT PINNED:|pin-monitor/);
    expect(verified.error).toContain("Recorded history changed during verification");
    expect((await import("../scripts/deploy/governed-turn-probe.mjs")).probeCanRefresh(verified)).toBe(false);
  } finally { ledger.restore(); }
});
test("a release that completes the task while its turn waits for settled history wins; the turn is not dispatched (P0-62 review)", async () => {
  const s = service();
  const task = await idle(s, (await s.start(actor, input("Synthetic CAS turn one."))).taskId);
  // Rows that other chats add hold nothing up. A signing key that moves while it is read does.
  const ledger = movingLedger(join(fs.realpathSync(root), ".amc", "keys", "monitor_ed25519.pub"));
  try {
    ledger.move(1_000_000); // every read meets a moving key, so dispatch waits for settled history
    const submitted = s.turn(actor, task.taskId, { clientRequestId: randomUUID(), expectedRevision: 1, prompt: "Synthetic CAS turn two." });
    await new Promise(done => setTimeout(done, 200));
    const released = await s.release(actor, task.taskId, 2);
    expect(released.state).toBe("released");
    ledger.move(0);
    await expect(submitted).rejects.toMatchObject({ code: "NATIVE_TASK_CHANGED" });
    expect(s.poll(actor, task.taskId).task.state).toBe("released");
    expect(rows(task.sessionId).filter(row => row.event_type === "request/header"), "the waiting turn was never sent").toHaveLength(1);
  } finally { ledger.restore(); }
});

test("archive frees a current-history slot while retaining sealed evidence and all dedup identities after restart", async () => {
  const s = service(), request = input("Archive first recorded turn.");
  let task = await s.start(actor, request); task = await idle(s, task.taskId);
  const turn = { clientRequestId: randomUUID(), expectedRevision: task.revision, prompt: "Archive retained follow-up." };
  await s.turn(actor, task.taskId, turn); task = await idle(s, task.taskId);
  task = await s.verify(actor, task.taskId, task.revision);
  expect(task.state).toBe("closed"); expect(task.archived).toBe(false);
  const store = new NativeTaskDescriptors(root), original = store.read(task.taskId)!;
  const recorded = rows(task.sessionId);
  // Capacity is exercised with signed control metadata; only the real task above
  // supplies native runtime/evidence acceptance. These are not 255 executed tasks.
  store.lock(() => {
    for (let index = 0; index < 255; index++) {
      const requestId = randomUUID();
      store.write({ ...original, taskId: nativeTaskId(actor.principalId, requestId), revision: 1,
        submissions: [{ clientRequestId: requestId, bodyHash: original.submissions[0]!.bodyHash, revision: 1 }] });
    }
  });
  const next = input("Admission after explicit archival.");
  await expect(s.start(actor, next)).rejects.toMatchObject({ code: "NATIVE_TASK_HISTORY_LIMIT" });
  const archived = s.archive(actor, task.taskId, task.revision);
  expect(archived).toMatchObject({ taskId: task.taskId, sessionId: task.sessionId, revision: task.revision,
    state: "closed", archived: true, canResume: false, clientRequestId: request.clientRequestId, lastClientRequestId: turn.clientRequestId });
  expect(rows(task.sessionId)).toEqual(recorded);
  expect(store.list()).toHaveLength(255); expect(store.list(true)).toHaveLength(256);
  expect(store.read(task.taskId)?.submissions).toEqual(original.submissions);
  const descriptorPath = join(store.directory, `${task.taskId}.json`), archiveBytes = readFileSync(descriptorPath);
  expect(s.archive(actor, task.taskId, task.revision).archived).toBe(true);
  expect(readFileSync(descriptorPath)).toEqual(archiveBytes);
  await s.close();
  const restarted = service();
  expect(restarted.poll(actor, task.taskId).events.some(event => event.kind === "user" && event.text === turn.prompt)).toBe(true);
  expect((await restarted.start(actor, request)).archived).toBe(true);
  expect((await restarted.turn(actor, task.taskId, turn)).archived).toBe(true);
  expect(rows(task.sessionId)).toEqual(recorded);
  await expect(restarted.start(actor, { ...request, prompt: "conflicting original content" })).rejects.toMatchObject({ code: "NATIVE_REQUEST_CONFLICT" });
  await expect(restarted.start(actor, { ...next, clientRequestId: turn.clientRequestId })).rejects.toMatchObject({ code: "NATIVE_REQUEST_CONFLICT" });
  await expect(restarted.turn(actor, task.taskId, { ...turn, clientRequestId: randomUUID(), expectedRevision: task.revision }))
    .rejects.toMatchObject({ code: "NATIVE_TASK_ARCHIVED" });
  await expect(restarted.resume(actor, task.taskId, task.revision)).rejects.toMatchObject({ code: "NATIVE_TASK_ARCHIVED" });
  const admitted = await restarted.start(actor, next); await idle(restarted, admitted.taskId);
  expect(admitted.taskId).not.toBe(task.taskId);
  expect(store.list()).toHaveLength(256);
  expect(rows(task.sessionId)).toEqual(recorded);
  await restarted.release(actor, admitted.taskId, admitted.revision);
}, 90_000);

test("archive refuses active, foreign, stale, unsealed and uncertain tasks without changing retained metadata", async () => {
  const s = service(), request = input(), taskId = nativeTaskId(actor.principalId, request.clientRequestId);
  const starting = s.start(actor, request);
  expect(() => s.archive(actor, taskId, 1)).toThrow("operations to finish");
  await starting; let task = await idle(s, taskId);
  const store = new NativeTaskDescriptors(root), path = join(store.directory, `${taskId}.json`);
  let before = readFileSync(path);
  expect(() => s.archive({ ...actor, principalId: "different-owner" }, taskId, 1)).toThrow("not found");
  expect(() => s.archive({ ...actor, agentId: "other-agent" }, taskId, 1)).toThrow("not found");
  expect(() => s.archive(actor, taskId, 0)).toThrow("revision changed");
  expect(() => s.archive(actor, taskId, 1)).toThrow("operations to finish");
  expect(readFileSync(path)).toEqual(before);
  await s.release(actor, taskId, 1);
  // A signed control flag alone cannot substitute for an authenticated close.
  store.lock(() => store.write({ ...store.read(taskId)!, closed: true }));
  before = readFileSync(path);
  const observer = service();
  expect(() => observer.archive(actor, taskId, 1)).toThrow("session is still open");
  expect(readFileSync(path)).toEqual(before);
  store.lock(() => store.write({ ...store.read(taskId)!, closed: false, pendingTurn: true }));
  before = readFileSync(path);
  expect(() => service().archive(actor, taskId, 1)).toThrow("prior submission is unresolved");
  expect(readFileSync(path)).toEqual(before);
  expect(task.archived).toBe(false);
}, 60_000);

test("archive authenticates evidence again and hidden archived descriptors still fail closed on tampering", async () => {
  const s = service(); let task = await s.start(actor, input()); task = await idle(s, task.taskId);
  task = await s.verify(actor, task.taskId, task.revision); expect(task.state).toBe("closed");
  const store = new NativeTaskDescriptors(root), path = join(store.directory, `${task.taskId}.json`), before = readFileSync(path);
  const ledger = openLedger(root);
  try {
    const close = ledger.db.prepare("SELECT id, writer_sig FROM evidence_events WHERE session_id = ? AND event_type = 'session/close'").get(task.sessionId) as { id: string; writer_sig: string } | undefined;
    expect(close).toBeDefined();
    if (!close) throw new Error("Fixture requires an authenticated session/close row before tampering");
    const trigger = ledger.db.prepare("SELECT sql FROM sqlite_master WHERE type = 'trigger' AND name = 'protect_evidence_immutable'").get() as { sql: string } | undefined;
    expect(trigger).toBeDefined();
    if (!trigger) throw new Error("Fixture requires the production immutable-evidence trigger");
    const readClose = () => ledger.db.prepare("SELECT * FROM evidence_events WHERE id = ?").get(close.id);
    const original = readClose();
    const updateSignature = (signature: string) => ledger.db.prepare("UPDATE evidence_events SET writer_sig = ? WHERE id = ?").run(signature, close.id);
    // Ordinary SQL mutation must remain blocked. The attack below models a
    // hostile owner rewriting this disposable database beyond that storage guard.
    expect(() => updateSignature("tampered-archive-close")).toThrow("evidence immutable fields changed");
    expect(readClose()).toEqual(original);
    const rewriteFixtureSignature = (signature: string) => ledger.db.transaction(() => {
      ledger.db.exec("DROP TRIGGER protect_evidence_immutable");
      expect(updateSignature(signature).changes).toBe(1);
      // Restore the exact production guard before any archive/verifier call.
      ledger.db.exec(trigger.sql);
    }).immediate();
    try {
      rewriteFixtureSignature("tampered-archive-close");
      expect(readClose()).toEqual({ ...(original as Record<string, unknown>), writer_sig: "tampered-archive-close" });
      expect(ledger.db.prepare("SELECT sql FROM sqlite_master WHERE type = 'trigger' AND name = 'protect_evidence_immutable'").get()).toEqual(trigger);
      expect(() => updateSignature("another-forgery")).toThrow("evidence immutable fields changed");
      expect(() => s.archive(actor, task.taskId, task.revision)).toThrow("evidence did not authenticate");
      expect(readFileSync(path)).toEqual(before);
    } finally {
      rewriteFixtureSignature(close.writer_sig);
      expect(readClose()).toEqual(original);
    }
  } finally { ledger.close(); }
  s.archive(actor, task.taskId, task.revision);
  const authentic = readFileSync(path), envelope = JSON.parse(authentic.toString("utf8"));
  delete envelope.descriptor.archivedAt; writeFileSync(path, JSON.stringify(envelope));
  try {
    expect(() => s.list(actor)).toThrow("did not verify");
    await expect(s.start(actor, input())).rejects.toMatchObject({ code: "NATIVE_TASK_DESCRIPTOR_UNTRUSTED" });
  } finally { writeFileSync(path, authentic); }
}, 60_000);

test("a physical workspace alias runs the same native session, while a different ACP root is refused", async () => {
  const alias = join(root, "same-workspace-alias"); symlinkSync(root, alias, "junction");
  const s = service(alias), task = await s.start(actor, input("Alias workspace recording."));
  const settled = await idle(s, task.taskId);
  expect(rows(settled.sessionId).filter(row => row.event_type === "request/header")).toHaveLength(1);
  await s.release(actor, task.taskId, 1);
  const unrelated = join(root, "different-workspace"); mkdirSync(unrelated);
  const child = spawn(process.execPath, [resolve("dist/cli.js"), "acp", "--provider", "stub", "--credentials-mode", "operator-only",
    "--credentials-home", credentialHome, "--credentials-file", join(credentialHome, ".credentials.yaml")], {
    cwd: root, env: { HOME: credentialHome, PATH: process.env.PATH, AMC_VAULT_PASSPHRASE: pass, AMC_TRUST_WORKSPACE: "1" }, stdio: "pipe"
  });
  child.stderr.resume(); let buffer = "";
  const frames: Array<{ id?: number; error?: { code?: number }; result?: unknown }> = [];
  child.stdout.setEncoding("utf8"); child.stdout.on("data", (chunk: string) => {
    buffer += chunk; for (let at = buffer.indexOf("\n"); at >= 0; at = buffer.indexOf("\n")) {
      const line = buffer.slice(0, at); buffer = buffer.slice(at + 1); if (line.trim()) frames.push(JSON.parse(line));
    }
  });
  async function request(id: number, method: string, params: object) {
    child.stdin.write(`${JSON.stringify({ jsonrpc: "2.0", id, method, params })}\n`);
    const deadline = Date.now() + (method === "initialize" ? 10_000 : 5000);
    while (!frames.some(frame => frame.id === id)) {
      if (Date.now() > deadline || child.exitCode !== null) throw new Error("Actual ACP scope fixture did not answer.");
      await new Promise(done => setTimeout(done, 20));
    }
    return frames.find(frame => frame.id === id)!;
  }
  try {
    expect((await request(1, "initialize", { protocolVersion: 1, clientCapabilities: {} })).result).toBeDefined();
    const before = rows();
    expect((await request(2, "session/new", { cwd: unrelated, mcpServers: [] })).error?.code).toBe(-32602);
    expect(rows()).toEqual(before);
  } finally {
    if (child.exitCode === null && child.signalCode === null) {
      await new Promise<void>(done => { const timer = setTimeout(() => child.kill("SIGKILL"), 3000);
        child.once("close", () => { clearTimeout(timer); done(); }); child.stdin.end(); });
    }
  }
}, 40_000);

test("fork (P2-13): an owned child task whose session names the verified parent, its phases reported, and an unverifiable parent refused by code", async () => {
  const s = service();
  let parent = await s.start(actor, input("Synthetic parent turn."));
  parent = await idle(s, parent.taskId);
  expect(parent.execution).toEqual({ sessionId: parent.sessionId, receiptStates: [], recheckFailures: [],
    phases: { admission: "succeeded", "model-completion": "succeeded", "side-effect-completion": "succeeded", "evidence-verification": "pending" } });
  const request = { clientRequestId: randomUUID(), expectedRevision: parent.revision };
  const [child, again] = [await s.fork(actor, parent.taskId, request), await s.fork(actor, parent.taskId, request)];
  expect(again.taskId).toBe(child.taskId);
  expect(child).toMatchObject({ state: "idle", provider: "stub", tools: "none", revision: 1 });
  expect(child.sessionId).not.toBe(parent.sessionId);
  const opening = rows(child.sessionId).find(row => row.event_type === "session/open")!;
  expect((JSON.parse(opening.meta_json) as { parentSession: { sessionId: string } }).parentSession.sessionId).toBe(parent.sessionId);
  await s.turn(actor, child.taskId, { clientRequestId: randomUUID(), expectedRevision: 1, prompt: "Synthetic child turn." });
  expect((await idle(s, child.taskId)).execution?.phases["model-completion"]).toBe("succeeded");
  await expect(s.fork(actor, parent.taskId, { clientRequestId: randomUUID(), expectedRevision: 9 })).rejects.toMatchObject({ code: "NATIVE_STALE_REVISION" });
  await expect(s.fork({ ...actor, principalId: "studio-test:other" }, parent.taskId, request)).rejects.toMatchObject({ code: "NATIVE_TASK_NOT_FOUND" });
  await s.release(actor, child.taskId, 2); await s.release(actor, parent.taskId, parent.revision);

  // Tamper with the parent's signed rows: the runtime refuses the fork with the same coded reason every surface reports.
  const ledger = openLedger(root);
  try {
    for (const trigger of ["protect_evidence_immutable", "no_delete_evidence", "no_update_evidence"]) ledger.db.exec(`DROP TRIGGER IF EXISTS ${trigger}`);
    ledger.db.prepare("UPDATE evidence_events SET payload_sha256 = ? WHERE id = (SELECT id FROM evidence_events WHERE session_id = ? ORDER BY rowid LIMIT 1 OFFSET 1)")
      .run("0".repeat(64), parent.sessionId);
  } finally { ledger.close(); }
  await expect(s.fork(actor, parent.taskId, { clientRequestId: randomUUID(), expectedRevision: parent.revision }))
    .rejects.toMatchObject({ code: "NATIVE_FORK_TAMPERED" });
}, 120_000);

test("the same approval admits one pending example across Studio restarts and returns the task on an exact retry", async () => {
  const { taskBodyHash } = await import("../src/studio/nativeTaskDescriptors.js");
  const who = { principalId: "session:LOCAL_USER:creator", agentId: "default", demo: false };
  const store = new NativeTaskDescriptors(root);
  const s = service();
  const { pendingApprovedExample } = await import("./helpers/pendingApprovedExample.js");
  const make = () => pendingApprovedExample(root, who);
  const { request, trial, taskId, descriptor } = make();
  const next = make();
  store.lock(() => store.write(descriptor));
  const retry = await s.start(who, request, trial);
  expect(retry.taskId).toBe(taskId);
  expect(JSON.stringify(retry)).not.toContain(trial.dispatchSession.digest);
  await expect(s.start(who, next.request, next.trial)).rejects.toMatchObject({ code: "NATIVE_APPROVED_EXAMPLE_BUSY", statusCode: 409 });
  expect(store.read(next.taskId)).toBeNull();
  const observer = service();
  expect(observer.poll(who, taskId).task.pendingExampleStart).toBe(true);
  expect(() => observer.cancel({ ...who, principalId: "session:LOCAL_USER:someone" }, taskId, 1)).toThrow();
  expect(() => observer.cancel(who, taskId, 2)).toThrow();
  expect(store.read(taskId)?.pendingTurn).toBe(true);
  expect(observer.cancel(who, taskId, 1)).toMatchObject({ state: "failed", sessionId: null });
  expect(store.read(taskId)).toMatchObject({ pendingTurn: false, sessionId: null });
  expect((await s.start(who, request, trial)).pendingExampleStart).toBeUndefined();
  // Hold the SDK between admission and handing back a session. The real store and
  // a second service race cancellation against the first service's signed write.
  const { AMCNativeClient } = await import(pathToFileURL(resolve("dist/sdk/nativeAgentClient.js")).href) as typeof import("../src/sdk/nativeAgentClient.js");
  let reached!: () => void, unblock!: () => void;
  const entered = new Promise<void>(ready => { reached = ready; });
  const waiting = new Promise<void>(resume => { unblock = resume; });
  const release = vi.fn(async () => {}), close = vi.fn(async () => {});
  const start = vi.spyOn(AMCNativeClient, "start").mockResolvedValueOnce({
    capabilities: {}, newSession: async () => { reached(); await waiting; return { sessionId: "late-session", release }; }, close
  } as unknown as import("../src/sdk/nativeAgentClient.js").AMCNativeClient);
  const raced = make();
  const starting = s.start(who, raced.request, raced.trial);
  try {
    await Promise.race([entered, starting.then(task => { throw new Error(task.error ?? "did not reach session handoff"); })]);
    expect(observer.cancel(who, raced.taskId, 1).pendingExampleStart).toBeUndefined();
    unblock();
    expect(await starting).toMatchObject({ state: "failed", sessionId: null, error: expect.stringContaining("cancelled before startup finished") });
    expect(release).toHaveBeenCalledOnce();
    expect(close).toHaveBeenCalledOnce();
  } finally { unblock(); start.mockRestore(); await Promise.allSettled([starting]); }
  expect(store.read(raced.taskId)).toMatchObject({ pendingTurn: false, sessionId: null });
  expect(rows().filter(row => row.event_type === "request/header")).toHaveLength(0);

  // Only signed metadata fills the other slots. No extra sessions or runs.
  const template = store.read(taskId)!;
  store.lock(() => {
    for (let index = 0; index < 255; index++) {
      const id = randomUUID();
      store.write({ ...template, taskId: nativeTaskId(who.principalId, id), trial: undefined, dispatchSession: undefined,
        provider: "stub", model: null, submissions: [{ clientRequestId: id, bodyHash: taskBodyHash(id), revision: 1 }] });
    }
  });
  await expect(s.start(who, next.request, { ...next.trial, dispatchSession: undefined })).rejects.toMatchObject({ code: "NATIVE_REVIEW_CHANGED" });
  next.trial.assertCurrent.mockImplementationOnce(() => undefined).mockImplementation(() => { throw new Error("cancel startup"); });
  expect((await s.start(who, next.request, next.trial)).state).toBe("failed");
  expect(store.read(next.taskId)?.pendingTurn).toBe(false);
  expect(store.list()).toHaveLength(255);
  expect(store.list(true)).toHaveLength(258);
  expect((await s.start(who, request, trial)).taskId).toBe(taskId);
}, 90_000);


test("a signed A4 trial is bound to one reviewed prompt and cannot be resumed, forked, steered or extended", async () => {
  const who = { principalId: "session:LOCAL_USER:test", agentId: "default", demo: false };
  // Pin the freshly created fixture's monitor outside the managed workspace, as an operator would.
  const monitor = createHash("sha256").update(readFileSync(join(root, ".amc", "keys", "monitor_ed25519.pub"))).digest("hex");
  const s = service(root, { AMC_EXPECTED_MONITOR_FINGERPRINT: monitor });
  const request = { ...input(), maxSteps: 1, maxTokens: 1024 };
  const { contextDigest } = trialContext(root, who.agentId, "stub");
  const reviewed = { contextDigest, projectId: "a4p_" + "a".repeat(32),
    headDigest: "3".repeat(64), headSeq: 2, answersDigest: "1".repeat(64), packDigest: null, connection: "sample" } as const;
  const binding = trialReview(who, request, reviewed);
  const trial = { binding, assertCurrent: vi.fn() };
  await expect(s.start(who, { ...request, prompt: "Changed" }, trial)).rejects.toMatchObject({ code: "NATIVE_REVIEW_CHANGED" });
  await expect(s.start(who, request, { ...trial, secret: "irrelevant" })).rejects.toMatchObject({ code: "NATIVE_REVIEW_CHANGED" });
  // A review made under other instructions is well formed, yet startup compares it with the instructions in force.
  // The task fails before a session is attached, so nothing reaches a model. It has its own recheck hook, so the
  // count below still needs the recheck at dispatch.
  const other = { ...request, clientRequestId: randomUUID() };
  expect(await s.start(who, other, { assertCurrent: vi.fn(), binding: trialReview(who, other, { ...reviewed, contextDigest: "9".repeat(64) }) }))
    .toMatchObject({ state: "failed", sessionId: null, error: "The instructions changed before startup. Review the example again." });
  const started = await s.start(who, request, trial);
  expect(started.trial).toEqual(binding);
  expect(trial.assertCurrent.mock.calls.length).toBeGreaterThanOrEqual(2);
  const { taskId } = started;
  await expect.poll(() => s.poll(who, taskId).task.state, { timeout: 20000 }).toBe("closed");
  expect(s.poll(who, taskId).task.verification).toMatch(/^(externally-anchored|anchored-prefix)$/);
  expect((await s.start(who, request, trial)).taskId).toBe(taskId);
  await expect(s.start(who, request)).rejects.toMatchObject({ code: "NATIVE_REQUEST_CONFLICT" });
  expect(new NativeTaskDescriptors(root).read(taskId)?.trial).toEqual(binding);
  const refusal = { code: "NATIVE_TRIAL_COMPLETE" };
  await expect(s.turn(who, taskId, { expectedRevision: 1, prompt: "Extend", clientRequestId: randomUUID() })).rejects.toMatchObject(refusal);
  await expect(s.steer(who, taskId, { expectedRevision: 1, text: "Change" })).rejects.toMatchObject(refusal);
  await expect(s.fork(who, taskId, { expectedRevision: 1, clientRequestId: randomUUID() })).rejects.toMatchObject(refusal);
  await expect(s.resume(who, taskId, 1)).rejects.toMatchObject(refusal);
  const checked = await s.verify(who, taskId, 1);
  expect(checked.verification, checked.error ?? "sealed session").toMatch(/^(externally-anchored|anchored-prefix)$/);
}, 60_000);

test("a one-time key only reaches its selected trial child and leaves no credential in a task or the next launch", async () => {
  const { AMCNativeClient } = await import(pathToFileURL(resolve("dist/sdk/nativeAgentClient.js")).href) as typeof import("../src/sdk/nativeAgentClient.js");
  const spy = vi.spyOn(AMCNativeClient, "start").mockRejectedValue(new Error("fixture stops before network"));
  const owner = { principalId: "session:LOCAL_USER:owner", demo: false, agentId: "default" };
  const token = "example-ephemeral-" + randomUUID();
  try {
    const s = service(root, { ANTHROPIC_API_KEY: "configured-key", OPENAI_API_KEY: "unrelated-key" });
    const request = { ...input(), provider: "anthropic" as const, model: "sample-model", maxSteps: 1, maxTokens: 1024 };
    const binding = trialReview(owner, request, { projectId: "a4p_" + "4".repeat(32), headSeq: 1, headDigest: "4".repeat(64),
      packDigest: null, connection: "key", answersDigest: "1".repeat(64), contextDigest: trialContext(root, owner.agentId, request.provider).contextDigest });
    const result = await s.start(owner, request, { binding, secret: token, assertCurrent() {} });
    expect(spy).toHaveBeenCalledTimes(1);
    const options = spy.mock.calls[0]![0];
    expect(options.env?.ANTHROPIC_API_KEY).toBe(token);
    expect(options.env?.OPENAI_API_KEY).toBeUndefined();
    expect(options.maxRetries).toBe(0);
    expect(JSON.stringify({ ...options, env: undefined })).not.toContain(token);
    expect(JSON.stringify(result)).not.toContain(token);
    expect(JSON.stringify(new NativeTaskDescriptors(root).list())).not.toContain(token);
    await s.start(owner, { ...request, clientRequestId: randomUUID() });
    expect(spy.mock.calls[1]![0].env?.ANTHROPIC_API_KEY).toBe("configured-key");
  } finally { spy.mockRestore(); }
}, 40_000);

test("A4 Review accepts only the exact first submission recorded for a closed native build", async () => {
  const { reviewRefusals } = await import("../src/a4/assembleBuild.js");
  const who = { ...actor, demo: false };
  const s = service(), start = input("Write one fictional reminder.");
  const { taskId } = await s.start(who, start);
  const settled = await idle(s, taskId, who);
  const closed = await s.verify(who, taskId, settled.revision);
  expect(closed.state).toBe("closed");
  const check = (prompt: string) => {
    const session = { taskId, planTaskId: "build", ownerKey: "LOCAL_USER:owner", ownerUsername: "owner", start: { ...start, prompt } };
    const state = { project: { stage: "assemble", step: "built", agent_id: who.agentId },
      revisions: [{ stage: "assemble", revision_no: 3, spec_json: JSON.stringify({ build: { sessions: [session] } }) }] };
    return reviewRefusals({ ...who, service: s } as never, state as never, { key: session.ownerKey } as never, root);
  };
  expect(check("Write one fictional reminder.")).toEqual([]);
  expect(check("Write two fictional reminders.")).toEqual(["BUILD_SESSION_MISMATCH"]);
}, 60_000);
