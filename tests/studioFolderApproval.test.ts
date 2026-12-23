import { randomUUID } from "node:crypto";
import { existsSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { pathToFileURL } from "node:url";
import { afterEach, beforeAll, beforeEach, expect, test, vi } from "vitest";
import { initWorkspace } from "../src/workspace.js";
import { initToolsConfig } from "../src/toolhub/toolhubValidators.js";
import { startingToolsConfig } from "../src/setup/startingRules.js";
import { initUsersConfig } from "../src/auth/authApi.js";
import { initApprovalPolicy } from "../src/approvals/approvalPolicyEngine.js";
import { approvalOutcomeFields } from "../src/approvals/approvalOutcome.js";
import { listApprovalRequests } from "../src/approvals/approvalChainStore.js";
import { decideApprovalForIntent } from "../src/approvals/approvalEngine.js";
import { NativeTaskDescriptors } from "../src/studio/nativeTaskDescriptors.js";
import { applyStarterProfile } from "../src/setup/starterProfiles.js";
import type { NativeTaskActor, NativeTaskService } from "../src/studio/nativeTaskTypes.js";

let create: typeof import("../src/studio/nativeTaskService.js").createNativeTaskService;
beforeAll(async () => {
  create = (await import(pathToFileURL(resolve("dist/studio/nativeTaskService.js")).href) as typeof import("../src/studio/nativeTaskService.js")).createNativeTaskService;
}, 60000);

const agentId = "default";
let workspace: string, home: string, service: NativeTaskService;
beforeEach(() => {
  workspace = realpathSync(mkdtempSync(join(tmpdir(), "studio-folder-")));
  home = realpathSync(mkdtempSync(join(tmpdir(), "studio-home-")));
  vi.stubEnv("AMC_VAULT_PASSPHRASE", randomUUID());
});
afterEach(async () => {
  await service?.close();
  for (const root of [workspace, home]) rmSync(root, { recursive: true, force: true });
  vi.unstubAllEnvs();
});

async function setup(regulated = false) {
  initWorkspace({ workspacePath: workspace, trustBoundaryMode: "isolated", startingRules: !regulated });
  const account = { username: "owner", password: randomUUID() };
  const { owner } = regulated ? applyStarterProfile(workspace, "regulated", account) : initUsersConfig({ workspace, ...account });
  if (!regulated) {
    initApprovalPolicy(workspace);
    const config = startingToolsConfig();
    config.tools.allowedTools.push({ name: "apply_patch", actionClass: "WRITE_LOW", allow: { paths: ["./**"] } });
    initToolsConfig(workspace, config);
  }
  const actor: NativeTaskActor = { principalId: "session:LOCAL_USER:" + owner.userId, agentId, demo: false, pageChat: true };
  service = create({ workspace, credentialsHome: home, credentialsFile: join(home, ".credentials.yaml"),
    environment: { HOME: home, PATH: process.env.PATH, AMC_TRUST_WORKSPACE: "1", AMC_VAULT_PASSPHRASE: process.env.AMC_VAULT_PASSPHRASE } });
  const { scope } = await service.configuration(actor);
  expect(scope.ready, scope.message).toBe(true);
  writeFileSync(join(workspace, "in.txt"), "start");
  const request = { clientRequestId: randomUUID(), agentId, provider: "stub", tools: "workspace", toolsDigest: scope.digest!,
    prompt: prompt("fs.read", { path: "in.txt" }) } as const;
  return { actor, request, owner, descriptors: new NativeTaskDescriptors(workspace) };
}

const prompt = (tool: string, args: object) => JSON.stringify({ tool, arguments: args });
const questions = () => listApprovalRequests({ workspace, agentId });
async function idle(actor: NativeTaskActor, id: string) {
  const task = () => service.poll(actor, id).task;
  await expect.poll(() => task().state, { timeout: 15000, interval: 150 }).toBe("idle");
  return task();
}

test("a page chat reads, lists, forks and writes with the starter's one yes", async () => {
  const { actor, request, owner, descriptors } = await setup();
  await expect(service.start(actor, { ...request, approvalMode: "accept-edits" } as typeof request)).rejects.toMatchObject({ statusCode: 400 });
  const { taskId } = await service.start(actor, request);
  expect(descriptors.read(taskId)).toMatchObject({ approvalMode: "default" });
  const first = await idle(actor, taskId);
  await service.release(actor, taskId, first.revision);
  const resumed = await service.resume(actor, taskId, first.revision);
  await service.turn(actor, taskId, { expectedRevision: resumed.revision, clientRequestId: randomUUID(), prompt: prompt("ls", {}) });
  const parent = await idle(actor, taskId);
  const results = service.poll(actor, taskId).events.filter(event => event.kind === "tool-update" && event.status === "completed");
  expect(results.map(event => event.text)).toEqual([expect.stringContaining("start"), expect.stringContaining("in.txt")]);
  expect(questions()).toHaveLength(0);
  const child = await service.fork(actor, taskId, { expectedRevision: parent.revision, clientRequestId: randomUUID() });
  expect(descriptors.read(child.taskId)).toMatchObject({ approvalMode: "default" });
  await service.turn(actor, child.taskId, { expectedRevision: child.revision, clientRequestId: randomUUID(),
    prompt: prompt("fs.write", { path: "out.txt", content: "done" }) });
  await expect.poll(questions, { timeout: 12000 }).toHaveLength(1);
  expect(questions()[0]).toMatchObject({ actionClass: "WRITE_LOW", requiredApprovals: 1, initiator: "LOCAL_USER:" + owner.userId });
  decideApprovalForIntent({ workspace, agentId, approvalId: questions()[0]!.approvalRequestId, decision: "APPROVED", mode: "EXECUTE",
    reason: "Reviewed", username: owner.username, userId: owner.userId, userRoles: ["OWNER"], reviewerAuthentication: "authenticated" });
  await idle(actor, child.taskId);
  expect(readFileSync(join(workspace, "out.txt"), "utf8")).toBe("done");
  await service.turn(actor, child.taskId, { expectedRevision: service.poll(actor, child.taskId).task.revision,
    clientRequestId: randomUUID(), prompt: prompt("apply_patch", { patch: "*** Begin Patch\n*** Delete File: out.txt\n*** End Patch" }) });
  await expect.poll(questions, { timeout: 12000 }).toHaveLength(2);
  const deletion = questions().find(r => r.toolName === "apply_patch")!;
  expect(deletion).toMatchObject({ actionClass: "WRITE_HIGH", requiredApprovals: 2 });
  for (const username of ["one", "two"]) {
    expect(existsSync(join(workspace, "out.txt"))).toBe(true);
    decideApprovalForIntent({ workspace, agentId, approvalId: deletion.approvalRequestId, decision: "APPROVED", mode: "EXECUTE",
      reason: "Reviewed", username, userId: username, userRoles: ["OWNER"], reviewerAuthentication: "authenticated" });
  }
  await idle(actor, child.taskId);
  expect(existsSync(join(workspace, "out.txt"))).toBe(false);
  await service.turn(actor, child.taskId, { expectedRevision: service.poll(actor, child.taskId).task.revision,
    clientRequestId: randomUUID(), prompt: prompt("fs.write", { path: "later.txt", content: "overwrite" }) });
  await expect.poll(questions, { timeout: 12000 }).toHaveLength(3);
  const stale = questions().find(r => r.status === "PENDING")!;
  expect(stale.files).toEqual([{ path: "later.txt", op: "create", beforeSha256: null }]);
  writeFileSync(join(workspace, "later.txt"), "keep");
  decideApprovalForIntent({ workspace, agentId, approvalId: stale.approvalRequestId, decision: "APPROVED", mode: "EXECUTE",
    reason: "Reviewed", username: owner.username, userId: owner.userId, userRoles: ["OWNER"], reviewerAuthentication: "authenticated" });
  await idle(actor, child.taskId);
  expect(approvalOutcomeFields(workspace, agentId, stale.approvalRequestId)).toEqual({
    happened: "ended", afterYes: null, sentence: "The file changed. Ask again."
  });
  expect(readFileSync(join(workspace, "later.txt"), "utf8")).toBe("keep");
  expect(service.poll(actor, child.taskId).events).toContainEqual(expect.objectContaining({
    kind: "tool-update", text: expect.stringContaining("The file changed. Ask again.")
  }));
}, 90000);

test.each([false, true])("a descriptor without a page mode still asks on read (regulated %s)", async regulated => {
  const { actor, request, descriptors } = await setup(regulated);
  const { pageChat: _page, ...build } = actor;
  const { taskId } = await service.start(regulated ? actor : build, request);
  expect(descriptors.read(taskId)).not.toHaveProperty("approvalMode");
  await expect.poll(questions, { timeout: 12000 }).toMatchObject([{ actionClass: "WRITE_HIGH", requiredApprovals: 2, requireDistinctUsers: true }]);
  service.cancel(actor, taskId, 1);
}, 60000);
