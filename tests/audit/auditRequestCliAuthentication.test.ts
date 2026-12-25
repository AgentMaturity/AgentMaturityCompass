import { spawnSync } from "node:child_process";
import { mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { Command } from "commander";
import { afterEach, describe, expect, it, vi } from "vitest";
import { approvalPolicyPath } from "../../src/approvals/approvalPolicyEngine.js";
import { approvalCallField } from "../../src/evidence/sessionAudit.js";

import { initWorkspace } from "../../src/workspace.js";
import { initActionPolicy } from "../../src/governor/actionPolicyEngine.js";
import { initToolsConfig } from "../../src/toolhub/toolhubValidators.js";
import { initBudgets } from "../../src/budgets/budgets.js";
import { addUser, createSession, initUsersConfig } from "../../src/auth/authApi.js";
import type { UserRole } from "../../src/auth/roles.js";
import { listApprovalDecisions, listApprovalRequests, loadApprovalRequestRecord } from "../../src/approvals/approvalChainStore.js";
import { approvalRequestBindingDigest } from "../../src/approvals/approvalSchemas.js";
import { getApprovalInboxItem } from "../../src/approvals/approvalInbox.js";
import { registerApprovalCliCommands } from "../../src/approvals/approvalCliCommands.js";
import { auditBinderExportRequestCli, auditBinderExportExecuteCli, auditRequestApproveCli, auditRequestApproveSummary, auditRequestCreateCliAsync } from "../../src/audit/auditCli.js";
import { auditRequestApproveForApi, auditRequestFulfillForApi, auditRequestListForApi } from "../../src/audit/auditApi.js";
import { decideApprovalForIntent } from "../../src/approvals/approvalEngine.js";
import { setMode } from "../../src/mode/mode.js";
import { sha256Hex } from "../../src/utils/hash.js";

/**
 * T-097: `audit request create` and `audit request approve` take their actor from a signed-in session, a typed name must
 * be that session's user, and a fulfilled request names only the approvals the quorum counted.
 */
const roots: string[] = [];
const startCwd = process.cwd();
afterEach(() => {
  process.chdir(startCwd);
  process.exitCode = 0;
  vi.restoreAllMocks();
  for (const root of roots.splice(0)) rmSync(root, { recursive: true, force: true });
});

function fixture() {
  process.env["AMC_VAULT_PASSPHRASE"] = "amc-audit-request-cli-auth-passphrase";
  const root = realpathSync(mkdtempSync(join(tmpdir(), "amc-audit-request-cli-auth-")));
  roots.push(root);
  const workspace = join(root, "ws");
  initWorkspace({ workspacePath: workspace, agentId: "default", trustBoundaryMode: "isolated" });
  initActionPolicy(workspace);
  initToolsConfig(workspace);
  initBudgets(workspace, "default");
  initUsersConfig({ workspace, username: "fixture-owner", password: "fixture-owner-password" });
  const login = (username: string, roles: UserRole[]) => {
    const user = addUser({ workspace, username, roles, password: `${username}-fixture-password` });
    const tokenFile = join(root, `${username}.token`);
    writeFileSync(tokenFile, createSession({ workspace, user }).token, { mode: 0o600 });
    return { user, tokenFile };
  };
  process.chdir(workspace);
  return { root, workspace, login };
}

type Fixture = ReturnType<typeof fixture>;
const items = "control:ACCESS_CONTROL.SSO_SCIM";
const hash16 = (value: string) => sha256Hex(value).slice(0, 16);

function create(f: Fixture, extra: { sessionTokenFile?: string; requester?: string }) {
  return auditRequestCreateCliAsync({ workspace: f.workspace, scope: "workspace", items, ...extra });
}

function approve(f: Fixture, requestId: string, extra: { sessionTokenFile?: string; actor?: string }) {
  return auditRequestApproveCli({ workspace: f.workspace, requestId, reason: "owner reviewed", ...extra });
}

async function approvalsCli(...args: string[]): Promise<void> {
  const program = new Command();
  program.exitOverride();
  registerApprovalCliCommands(program);
  vi.spyOn(console, "log").mockImplementation(() => undefined);
  await program.parseAsync(["approvals", ...args], { from: "user" });
}

/** A reviewer's authenticated EXECUTE approval through `amc approvals approve`, bound to the reviewed request digest. */
function reviewerApprove(f: Fixture, approvalId: string, who: { user: { userId: string; username: string; roles: UserRole[] }; tokenFile: string }) {
  const digest = getApprovalInboxItem({ workspace: f.workspace, agentId: "default", approvalRequestId: approvalId }).requestDigestSha256;
  return approvalsCli("approve", "--agent", "default", "--mode", "execute", "--reason", "reviewed", "--user-id", who.user.userId,
    "--username", who.user.username, "--roles", who.user.roles.join(","), "--session-token-file", who.tokenFile, "--expect-request-digest", digest, approvalId);
}

/** The installed command itself: only a real process has an exit code. */
const CLI = resolve(startCwd, "dist/cli.js");
const amc = (f: Fixture, ...args: string[]) => spawnSync(process.execPath, [CLI, ...args], { cwd: f.workspace, encoding: "utf8",
  env: { ...process.env, HOME: f.root, AMC_HOME: join(f.root, "amc-home"), NO_COLOR: "1", FORCE_COLOR: undefined } });

const allDecisions = (f: Fixture) => listApprovalDecisions({ workspace: f.workspace, agentId: "default", includeUncounted: true });
const onlyRequest = (f: Fixture) => { const rows = auditRequestListForApi(f.workspace); expect(rows).toHaveLength(1); return rows[0]!; };

describe("audit request create binds the requester to the session", () => {
  it("shows only the signed report selection to the reviewer and holds a changed destination", async () => {
    const f = fixture(), requester = f.login("asha", ["OWNER"]), auditor = f.login("ada", ["AUDITOR"]);
    const share = auditBinderExportRequestCli({ workspace: f.workspace, scope: "agent", id: "default",
      agentId: "default", outFile: join(f.workspace, "external.amcaudit"), sessionTokenFile: requester.tokenFile });
    const grant = () => getApprovalInboxItem({ workspace: f.workspace, agentId: "default", approvalRequestId: share.approvalRequestId });
    const call = (roles: UserRole[]) => approvalCallField(f.workspace, grant().request, "PENDING", {
      isAdmin: false, userId: auditor.user.userId, roles
    }).call;
    expect(call(["VIEWER"])).toBeUndefined();
    const detail = call(["AUDITOR"]);
    expect(detail).toMatchObject({ approveHere: true, digest: grant().request.boundHashes.intentHash });
    expect(JSON.stringify(detail)).toContain("external.amcaudit");
    expect(JSON.stringify(detail)).not.toContain(f.workspace);
    await approvalsCli("show", "--agent", "default", share.approvalRequestId);
    expect(String(vi.mocked(console.log).mock.calls.at(-1)?.[0])).not.toContain("external.amcaudit");
    await approvalsCli("show", "--agent", "default", "--session-token-file", auditor.tokenFile, share.approvalRequestId);
    const shown = JSON.parse(String(vi.mocked(console.log).mock.calls.at(-1)?.[0]));
    expect(shown.call).toEqual(detail);
    const path = join(f.workspace, ".amc", "audit", "binders", "pending", share.approvalRequestId + ".json");
    const body = JSON.parse(readFileSync(path, "utf8"));
    writeFileSync(path, JSON.stringify({ ...body, outFile: join(f.workspace, "changed.amcaudit") }));
    expect(call(["AUDITOR"])).toHaveProperty("unavailable");
    expect(grant().contextIntegrity.valid).toBe(false);
    await expect(reviewerApprove(f, share.approvalRequestId, auditor)).rejects.toThrow(/changed or is no longer trusted|untrusted|export|report/i);
    expect(allDecisions(f)).toHaveLength(0);
  });

  it("distinguishes a sibling directory and withholds external paths outside the signed review audience", async () => {
    const f = fixture(), requester = f.login("asha", ["OWNER"]), auditor = f.login("ada", ["AUDITOR"]);
    expect(() => auditBinderExportRequestCli({ workspace: f.workspace, scope: "agent", id: "default",
      agentId: "default", outFile: join(f.workspace, "hidden\u202E.amcaudit"), sessionTokenFile: requester.tokenFile })).toThrow(/visible/);
    const share = auditBinderExportRequestCli({ workspace: f.workspace, scope: "agent", id: "default",
      agentId: "default", outFile: join(f.workspace + "-reports", "send.amcaudit"), sessionTokenFile: requester.tokenFile });
    const { request } = getApprovalInboxItem({ workspace: f.workspace, agentId: "default", approvalRequestId: share.approvalRequestId });
    const viewer = { isAdmin: false, userId: auditor.user.userId, roles: auditor.user.roles };
    const detail = approvalCallField(f.workspace, request, "PENDING", viewer).call;
    expect(detail).toMatchObject({ folder: "Outside this workspace", approveHere: true });
    expect(JSON.stringify(detail)).toContain("ws-reports");
    expect(JSON.stringify(detail)).not.toContain(f.root);
    expect(approvalCallField(f.workspace, request, "PENDING", { isAdmin: true, userId: null, roles: ["OWNER"] })).toEqual({});
    expect(approvalCallField(f.workspace, { ...request, rolesAllowed: ["OWNER"] }, "PENDING", viewer)).toEqual({});
    writeFileSync(approvalPolicyPath(f.workspace) + ".sig", "{}");
    expect(approvalCallField(f.workspace, request, "PENDING", viewer)).toEqual({});
  });

  it("keeps one place for an owner when two auditors review a full export first", async () => {
    const f = fixture(), requester = f.login("asha", ["OWNER"]), owner = f.login("olga", ["OWNER"]);
    const share = auditBinderExportRequestCli({ workspace: f.workspace, scope: "workspace", agentId: "default",
      outFile: join(f.workspace, "external.amcaudit"), sessionTokenFile: requester.tokenFile });
    const show = () => getApprovalInboxItem({ workspace: f.workspace, agentId: "default", approvalRequestId: share.approvalRequestId });
    await reviewerApprove(f, share.approvalRequestId, f.login("ada", ["AUDITOR"]));
    await reviewerApprove(f, share.approvalRequestId, f.login("bob", ["AUDITOR"]));
    expect(show()).toMatchObject({ status: "PENDING", executionReady: false, quorum: { received: 1, required: 2 } });
    await reviewerApprove(f, share.approvalRequestId, owner);
    expect(show()).toMatchObject({ status: "QUORUM_MET", executionReady: true, quorum: { received: 2 } });
    await expect(auditBinderExportExecuteCli({ workspace: f.workspace, approvalRequestId: share.approvalRequestId,
      sessionTokenFile: requester.tokenFile })).resolves.toMatchObject({ outFile: join(f.workspace, "external.amcaudit") });
  });

  it("binds external report sharing to an owner session and keeps the requester out of the quorum", async () => {
    const f = fixture(), requester = f.login("asha", ["OWNER"]), owner = f.login("olga", ["OWNER"]), auditor = f.login("ada", ["AUDITOR"]);
    const open = (sessionTokenFile?: string) => auditBinderExportRequestCli({ workspace: f.workspace, scope: "workspace",
      agentId: "default", outFile: join(f.workspace, "external.amcaudit"), sessionTokenFile });
    expect(() => open()).toThrow(/--session-token-file/);
    expect(() => open(auditor.tokenFile)).toThrow(/OWNER/);
    const raised = open(requester.tokenFile);
    const grant = getApprovalInboxItem({ workspace: f.workspace, agentId: "default", approvalRequestId: raised.approvalRequestId });
    expect(grant.request.initiator).toBe(requester.user.username);
    await expect(reviewerApprove(f, raised.approvalRequestId, requester)).rejects.toThrow(/initiator|own request/i);
    await reviewerApprove(f, raised.approvalRequestId, owner);
    await reviewerApprove(f, raised.approvalRequestId, auditor);
    const save = async (sessionTokenFile?: string) => auditBinderExportExecuteCli({ workspace: f.workspace,
      approvalRequestId: raised.approvalRequestId, sessionTokenFile });
    await expect(save()).rejects.toThrow(/--session-token-file/);
    await expect(save(auditor.tokenFile)).rejects.toThrow(/OWNER/);
    await expect(save(requester.tokenFile)).resolves.toMatchObject({ outFile: join(f.workspace, "external.amcaudit") });
  });

  it("refuses without a session token file, names the login command and writes nothing", async () => {
    const f = fixture();
    await expect(create(f, { requester: "auditor" })).rejects.toThrow(/--session-token-file.*amc approvals login/s);
    expect(auditRequestListForApi(f.workspace)).toHaveLength(0);
  });

  it("records the session's user as requester and refuses a typed name or a missing role", async () => {
    const f = fixture();
    const auditor = f.login("ada", ["AUDITOR"]);
    f.login("bob", ["AUDITOR"]);
    const viewer = f.login("val", ["VIEWER"]);
    await expect(create(f, { sessionTokenFile: auditor.tokenFile, requester: "bob" })).rejects.toThrow(/--requester does not match the signed-in user/);
    await expect(create(f, { sessionTokenFile: viewer.tokenFile })).rejects.toThrow(/requires the AUDITOR role/);
    expect(auditRequestListForApi(f.workspace)).toHaveLength(0);
    const out = await create(f, { sessionTokenFile: auditor.tokenFile, requester: "ada" });
    expect(out.request.requesterUserIdHash).toBe(hash16("ada"));
    expect(onlyRequest(f).requesterUserIdHash).toBe(hash16("ada"));
  });

  it("the user who created the request by session is refused as its approver", async () => {
    const f = fixture();
    const auditor = f.login("ada", ["AUDITOR"]);
    const owner = f.login("olga", ["OWNER"]);
    const created = await create(f, { sessionTokenFile: auditor.tokenFile });
    const raised = approve(f, created.request.requestId, { sessionTokenFile: owner.tokenFile });
    await expect(reviewerApprove(f, raised.approvalRequestId, auditor)).rejects.toThrow(/initiator cannot approve their own request/);
    expect(listApprovalDecisions({ workspace: f.workspace, agentId: "default", approvalRequestId: raised.approvalRequestId }).map(row => row.userId))
      .toEqual([owner.user.userId]);
  });
  it("the creator is refused when a decision carries the username as its user id, as the Studio approve route writes it", async () => {
    const f = fixture();
    const both = f.login("ada", ["AUDITOR", "OWNER"]);
    const owner = f.login("olga", ["OWNER"]);
    const requestId = (await create(f, { sessionTokenFile: both.tokenFile })).request.requestId;
    // Studio's approve route passes auth.username as both the user id and the username.
    expect(() => auditRequestApproveForApi({ workspace: f.workspace, requestId, actorUserId: "ada", actorUsername: "ada",
      actorRoles: ["AUDITOR", "OWNER"], reason: "studio-shaped", actorAuthentication: "authenticated" })).toThrow(/initiator cannot approve their own request/);
    expect(allDecisions(f)).toHaveLength(0);
    // A reviewer decision of the same shape on the raised approval is refused too.
    const approvalId = approve(f, requestId, { sessionTokenFile: owner.tokenFile }).approvalRequestId;
    const request = loadApprovalRequestRecord({ workspace: f.workspace, agentId: "default", approvalRequestId: approvalId });
    expect(() => decideApprovalForIntent({ reviewerAuthentication: "authenticated", workspace: f.workspace, agentId: "default", approvalId,
      decision: "APPROVED", mode: "EXECUTE", userId: "ada", username: "ada", userRoles: ["AUDITOR"], reason: "studio-shaped",
      expectedRequestDigestSha256: approvalRequestBindingDigest(request) })).toThrow(/initiator cannot approve their own request/);
    expect(allDecisions(f).map(row => row.userId)).toEqual([owner.user.userId]);
  });
});

describe("audit request approve binds the approver to the session", () => {
  it("refuses without a session token file, writes no decision and leaves the request open", async () => {
    const f = fixture();
    const auditor = f.login("ada", ["AUDITOR"]);
    const created = await create(f, { sessionTokenFile: auditor.tokenFile });
    expect(() => approve(f, created.request.requestId, { actor: "fixture-owner" })).toThrow(/--session-token-file.*amc approvals login/s);
    expect(allDecisions(f)).toHaveLength(0);
    expect(onlyRequest(f)).toMatchObject({ status: "OPEN", pendingApprovalRequestId: null });
  });

  it("refuses a typed actor, a missing role, an expired or altered token, and records the session's user when valid", async () => {
    const f = fixture();
    const auditor = f.login("ada", ["AUDITOR"]);
    const owner = f.login("olga", ["OWNER"]);
    const requestId = (await create(f, { sessionTokenFile: auditor.tokenFile })).request.requestId;
    expect(() => approve(f, requestId, { sessionTokenFile: owner.tokenFile, actor: "fixture-owner" })).toThrow(/--actor does not match the signed-in user/);
    expect(() => approve(f, requestId, { sessionTokenFile: auditor.tokenFile })).toThrow(/requires the OWNER role/);
    // Past the 8-hour session lifetime.
    const clock = vi.spyOn(Date, "now").mockReturnValue(Date.now() + 9 * 60 * 60_000);
    expect(() => approve(f, requestId, { sessionTokenFile: owner.tokenFile })).toThrow(/missing, expired, revoked or untrusted/);
    clock.mockRestore();
    const altered = join(f.root, "altered.token");
    const token = readFileSync(owner.tokenFile, "utf8").trim();
    writeFileSync(altered, `${token.slice(0, -2)}${token.endsWith("AA") ? "BB" : "AA"}`, { mode: 0o600 });
    expect(() => approve(f, requestId, { sessionTokenFile: altered })).toThrow(/missing, expired, revoked or untrusted/);
    expect(allDecisions(f)).toHaveLength(0);
    expect(onlyRequest(f)).toMatchObject({ status: "OPEN", pendingApprovalRequestId: null });

    const out = approve(f, requestId, { sessionTokenFile: owner.tokenFile, actor: "olga" });
    expect(allDecisions(f).map(row => [row.decision, row.userId, row.username, row.authentication]))
      .toEqual([["APPROVE_EXECUTE", owner.user.userId, "olga", "authenticated"]]);
    expect(onlyRequest(f).pendingApprovalRequestId).toBe(out.approvalRequestId);
  });

  it("refuses the requester as approver before anything is written", async () => {
    const f = fixture();
    const both = f.login("ada", ["AUDITOR", "OWNER"]);
    const requestId = (await create(f, { sessionTokenFile: both.tokenFile })).request.requestId;
    expect(() => approve(f, requestId, { sessionTokenFile: both.tokenFile })).toThrow(/initiator cannot approve their own request/);
    expect(listApprovalRequests({ workspace: f.workspace, agentId: "default" })).toHaveLength(0);
    expect(allDecisions(f)).toHaveLength(0);
    expect(onlyRequest(f)).toMatchObject({ status: "OPEN", pendingApprovalRequestId: null });
  });

  it("says an existing flow may no longer be pending instead of telling the user to approve it", () => {
    const summary = auditRequestApproveSummary({ created: false, approvalRequestId: "apprreq_x" });
    expect(summary).toMatch(/no decision was recorded/);
    expect(summary).toMatch(/If it is still pending, approve it with/);
  });

  it("a repeated approval that records nothing ends with exit code 1 and says so", async () => {
    const f = fixture(), owner = f.login("olga", ["OWNER"]);
    const { requestId } = (await create(f, { sessionTokenFile: f.login("asha", ["AUDITOR"]).tokenFile })).request;
    const again = () => amc(f, "audit", "request", "approve", requestId, "--session-token-file", owner.tokenFile);
    const first = again();
    expect(first.status, first.stderr).toBe(0);
    expect(first.stdout).toContain("your approval is recorded");
    const second = again();
    expect(second.stdout, second.stderr).toContain("no decision was recorded");
    expect(second.status).toBe(1);
    expect(allDecisions(f)).toHaveLength(1);
  }, 120_000);

  it("is blocked in agent mode", async () => {
    const f = fixture();
    const auditor = f.login("ada", ["AUDITOR"]);
    const owner = f.login("olga", ["OWNER"]);
    const requestId = (await create(f, { sessionTokenFile: auditor.tokenFile })).request.requestId;
    setMode(f.workspace, "agent");
    expect(() => approve(f, requestId, { sessionTokenFile: owner.tokenFile })).toThrow(/audit request approve' is blocked in agent mode/);
    expect(onlyRequest(f).pendingApprovalRequestId).toBeNull();
  });
});

describe("a fulfilled request names only the approvals the quorum counted", () => {
  async function raisedWithTwoApprovers() {
    const f = fixture();
    const auditor = f.login("ada", ["AUDITOR"]);
    const owner = f.login("olga", ["OWNER"]);
    const second = f.login("grace", ["AUDITOR"]);
    const requestId = (await create(f, { sessionTokenFile: auditor.tokenFile })).request.requestId;
    const approvalId = approve(f, requestId, { sessionTokenFile: owner.tokenFile }).approvalRequestId;
    return { f, owner, second, requestId, approvalId };
  }
  const fulfil = (f: Fixture, requestId: string) => auditRequestFulfillForApi({ workspace: f.workspace, requestId,
    outFile: ".amc/audit/binders/exports/workspace/workspace/requested.amcaudit" });

  it("a self-asserted vote that does not count neither holds the release nor is named in it", async () => {
    const { f, owner, second, requestId, approvalId } = await raisedWithTwoApprovers();
    await approvalsCli("approve", "--agent", "default", "--mode", "simulate", "--reason", "typed", "--username", "grace",
      "--user-id", second.user.userId, "--roles", "OWNER", approvalId);
    await reviewerApprove(f, approvalId, second);
    expect(allDecisions(f).map(row => row.authentication).sort()).toEqual(["authenticated", "authenticated", "self-asserted"]);
    const { request } = await fulfil(f, requestId);
    expect(request.status).toBe("FULFILLED");
    expect(request.approvals?.map(row => row.userIdHash)).toEqual([hash16(owner.user.userId), hash16(second.user.userId)]);
  });

  it("leaves out a signed-in user's approval that the quorum did not count", async () => {
    const { f, owner, second, requestId, approvalId } = await raisedWithTwoApprovers();
    const third = f.login("hedy", ["AUDITOR"]);
    const digest = getApprovalInboxItem({ workspace: f.workspace, agentId: "default", approvalRequestId: approvalId }).requestDigestSha256;
    await approvalsCli("approve", "--agent", "default", "--mode", "simulate", "--reason", "looked only", "--user-id", third.user.userId,
      "--username", "hedy", "--roles", "AUDITOR", "--session-token-file", third.tokenFile, "--expect-request-digest", digest, approvalId);
    await reviewerApprove(f, approvalId, second);
    const counted = listApprovalDecisions({ workspace: f.workspace, agentId: "default", approvalRequestId: approvalId });
    expect(counted.map(row => row.decision).sort()).toEqual(["APPROVE_EXECUTE", "APPROVE_EXECUTE", "APPROVE_SIMULATE"]);

    const fulfilled = await fulfil(f, requestId);
    expect(fulfilled.request.status).toBe("FULFILLED");
    const execute = counted.filter(row => row.decision === "APPROVE_EXECUTE");
    expect(fulfilled.request.approvals).toEqual(execute.map(row => ({ approvalEventHash: sha256Hex(row.approvalDecisionId),
      userIdHash: hash16(row.userId), role: row.userId === owner.user.userId ? "OWNER" : "AUDITOR" })));
    expect(fulfilled.request.approvals?.map(row => row.userIdHash)).not.toContain(hash16(third.user.userId));
  });
});
