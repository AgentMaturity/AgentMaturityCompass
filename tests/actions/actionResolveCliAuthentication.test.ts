import { mkdtempSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Command } from "commander";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { initWorkspace } from "../../src/workspace.js";
import { initActionPolicy } from "../../src/governor/actionPolicyEngine.js";
import { initToolsConfig } from "../../src/toolhub/toolhubValidators.js";
import { initBudgets } from "../../src/budgets/budgets.js";
import { addUser, createSession, initUsersConfig } from "../../src/auth/authApi.js";
import type { UserRole } from "../../src/auth/roles.js";
import { createApprovalForIntent, decideApprovalForIntent } from "../../src/approvals/approvalEngine.js";
import { approvalRequestBindingDigest } from "../../src/approvals/approvalChainStore.js";
import { registerActionCliCommands } from "../../src/actions/actionCliCommands.js";
import { requestManualResolution, resolveManually } from "../../src/actions/reconcile.js";

/**
 * T-097 D4: `amc action resolve` takes the operator from a signed-in session. The operator becomes the resolution
 * approval's initiator, so a typed name must not decide who the separation rule refuses.
 */
vi.mock("../../src/actions/reconcile.js", () => ({
  requestManualResolution: vi.fn(() => ({ approvalRequestId: "apprreq_0123456789abcdef0123456789abcdef", agentId: "default",
    actionClass: "FINANCIAL", requiredApprovals: 2 })),
  resolveManually: vi.fn(() => ({ state: "completed", effect: "applied", seq: 5 }))
}));

const roots: string[] = [];
const startCwd = process.cwd();
beforeEach(() => {
  vi.mocked(requestManualResolution).mockClear();
  vi.mocked(resolveManually).mockClear();
});
afterEach(() => {
  process.chdir(startCwd);
  process.exitCode = 0;
  for (const root of roots.splice(0)) rmSync(root, { recursive: true, force: true });
});

function fixture() {
  process.env["AMC_VAULT_PASSPHRASE"] = "amc-action-resolve-cli-auth-passphrase";
  const root = realpathSync(mkdtempSync(join(tmpdir(), "amc-action-resolve-cli-auth-")));
  roots.push(root);
  const workspace = join(root, "ws");
  initWorkspace({ workspacePath: workspace, agentId: "default", trustBoundaryMode: "isolated" });
  initActionPolicy(workspace);
  initToolsConfig(workspace);
  initBudgets(workspace, "default");
  initUsersConfig({ workspace, username: "fixture-owner", password: "fixture-owner-password" });
  const login = (username: string, roles: UserRole[] = ["OPERATOR"]) => {
    const user = addUser({ workspace, username, roles, password: `${username}-fixture-password` });
    const tokenFile = join(root, `${username}.token`);
    writeFileSync(tokenFile, createSession({ workspace, user }).token, { mode: 0o600 });
    return { user, tokenFile };
  };
  process.chdir(workspace);
  return { workspace, login };
}

async function resolveCli(...args: string[]): Promise<string[]> {
  const program = new Command();
  program.exitOverride();
  registerActionCliCommands(program);
  const lines: string[] = [];
  const log = vi.spyOn(console, "log").mockImplementation((line: unknown) => { lines.push(String(line)); });
  try {
    await program.parseAsync(["action", "resolve", "exec_0123456789abcdef0123456789abcdef", "--effect", "applied",
      "--note", "checked the ledger", ...args], { from: "user" });
  } finally { log.mockRestore(); }
  return lines;
}

const filedOperator = () => vi.mocked(requestManualResolution).mock.calls[0]?.[1].operatorId;

describe("action resolve binds the operator to the session", () => {
  it("refuses without a session token file, names the login command and files nothing", async () => {
    fixture();
    await expect(resolveCli("--operator", "ada")).rejects.toThrow(/--session-token-file.*amc approvals login/s);
    expect(requestManualResolution).not.toHaveBeenCalled();
    expect(resolveManually).not.toHaveBeenCalled();
  });

  it("refuses an --operator naming anyone but the signed-in user, on both the filing and the recording step", async () => {
    const f = fixture();
    const ada = f.login("ada");
    f.login("bob");
    await expect(resolveCli("--session-token-file", ada.tokenFile, "--operator", "bob")).rejects.toThrow(/--operator does not match the signed-in user/);
    await expect(resolveCli("--session-token-file", ada.tokenFile, "--operator", "bob", "--approval", "apprreq_0123456789abcdef0123456789abcdef"))
      .rejects.toThrow(/--operator does not match the signed-in user/);
    expect(requestManualResolution).not.toHaveBeenCalled();
    expect(resolveManually).not.toHaveBeenCalled();
  });

  it("files and records under the signed-in user's username, and the restated command carries the token file", async () => {
    const f = fixture();
    const ada = f.login("ada");
    const lines = await resolveCli("--session-token-file", ada.tokenFile, "--operator", ada.user.userId);
    expect(filedOperator()).toBe("ada");
    expect(lines.join("\n")).toContain(`--session-token-file ${JSON.stringify(ada.tokenFile)}`);
    await resolveCli("--session-token-file", ada.tokenFile, "--approval", "apprreq_0123456789abcdef0123456789abcdef", "--json");
    expect(vi.mocked(resolveManually).mock.calls[0]?.[1].operatorId).toBe("ada");
  });

  it("the bound operator is refused as an approver through CLI-shaped and Studio-shaped decisions", async () => {
    const f = fixture();
    const ada = f.login("ada", ["OPERATOR", "OWNER"]);
    await resolveCli("--session-token-file", ada.tokenFile);
    // reconcile.ts files the resolution approval with the operator as its initiator; do the same with the bound value.
    const created = createApprovalForIntent({ workspace: f.workspace, initiator: filedOperator(), agentId: "default", intentId: "resolve:exec_x",
      toolName: "fs.write", actionClass: "WRITE_HIGH", requestedMode: "EXECUTE", effectiveMode: "EXECUTE", riskTier: "high", intentPayload: { x: 1 } });
    const decide = (userId: string, username: string) => decideApprovalForIntent({ reviewerAuthentication: "authenticated", workspace: f.workspace,
      agentId: "default", approvalId: created.request.approvalRequestId, decision: "APPROVED", mode: "EXECUTE", userId, username,
      userRoles: ["OWNER"], reason: "self", expectedRequestDigestSha256: approvalRequestBindingDigest(created.request) });
    // `amc approvals approve --session-token-file` and the Studio approvals route record the session's user id; the Studio
    // audit approve route records the username as the user id. Every path records the real username.
    expect(() => decide(ada.user.userId, "ada")).toThrow(/initiator cannot approve their own request/);
    expect(() => decide("ada", "ada")).toThrow(/initiator cannot approve their own request/);
  });
});
