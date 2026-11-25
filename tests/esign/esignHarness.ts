import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { vi } from "vitest";
import YAML from "yaml";
import { createApprovalForIntent } from "../../src/approvals/approvalEngine.js";
import { approvalRequestBindingDigest, loadApprovalRequestRecord } from "../../src/approvals/approvalChainStore.js";
import type { ApprovalRequestRecord } from "../../src/approvals/approvalSchemas.js";
import { addUser, createSession, initUsersConfig } from "../../src/auth/authApi.js";
import type { UserRole } from "../../src/auth/roles.js";
import { installEsignPolicy } from "../../src/esign/esignPolicyAdmin.js";
import type { EsignIo } from "../../src/esign/esignSign.js";
import { AGENT_ENV_MARKERS } from "../../src/vault/operatorContext.js";
import { initWorkspace } from "../../src/workspace.js";

/**
 * Shared fixture for the HP-40 tests. Each test file mocks `interactiveOperator` itself (vi.mock must sit in the test
 * file). The fixture clears the agent markers (this suite may run under a coding agent); tests call vi.unstubAllEnvs.
 */
export const OWNER_PASSWORD = "esign-owner-password-0001";
export const APPROVER_PASSWORD = "esign-approver-password-0002";
export const SECOND_PASSWORD = "esign-second-password-0003";

export interface EsignFixture {
  root: string;
  workspace: string;
  owner: { userId: string; username: string; tokenFile: string; token: string };
  approver: { userId: string; username: string; tokenFile: string; token: string };
  second: { userId: string; username: string; tokenFile: string; token: string };
  cleanup: () => void;
}

function session(root: string, workspace: string, user: Parameters<typeof createSession>[0]["user"], name: string) {
  const { token } = createSession({ workspace, user });
  const tokenFile = join(root, `${name}.session`);
  writeFileSync(tokenFile, token, { mode: 0o600 });
  return { userId: user.userId, username: user.username, tokenFile, token };
}

export function makeFixture(opts: { approverFullName?: string } = {}): EsignFixture {
  const root = mkdtempSync(join(tmpdir(), "amc-esign-"));
  const workspace = join(root, "workspace");
  vi.stubEnv("AMC_HOME", join(root, "home"));
  vi.stubEnv("AMC_CONTROL_CHECKPOINT_DIR", join(root, "checkpoints"));
  for (const marker of AGENT_ENV_MARKERS) vi.stubEnv(marker, "");
  vi.stubEnv("AMC_NO_SIGN", "");
  vi.stubEnv("AMC_VAULT_PASSPHRASE", "esign-fixture-only");
  initWorkspace({ workspacePath: workspace, agentId: "default", trustBoundaryMode: "isolated" });
  const { owner } = initUsersConfig({ workspace, username: "owner", password: OWNER_PASSWORD });
  const approver = addUser({ workspace, username: "approver", roles: ["APPROVER"], password: APPROVER_PASSWORD,
    ...(opts.approverFullName === undefined ? {} : { fullName: opts.approverFullName }) });
  const second = addUser({ workspace, username: "second", roles: ["APPROVER"], password: SECOND_PASSWORD });
  return {
    root, workspace,
    owner: session(root, workspace, owner, "owner"),
    approver: session(root, workspace, approver, "approver"),
    second: session(root, workspace, second, "second"),
    cleanup: () => rmSync(root, { recursive: true, force: true })
  };
}

export const policyYaml = (rules: unknown[], meanings?: Array<{ id: string; label: string }>): Buffer =>
  Buffer.from(YAML.stringify({ schema: "amc.esign-policy/v1", ...(meanings === undefined ? {} : { meanings }), rules,
    reauthentication: { method: "password" } }));

/** Installs a policy as the owner; the caller's operator mock must answer ok. */
export async function installPolicy(fx: EsignFixture, rules: unknown[], meanings?: Array<{ id: string; label: string }>) {
  return installEsignPolicy({ workspace: fx.workspace, bytes: policyYaml(rules, meanings), sessionTokenFile: fx.owner.tokenFile });
}

export function createRequest(fx: EsignFixture, opts: { initiator?: string; actionClass?: "WRITE_HIGH" | "WRITE_LOW"; requiredApprovals?: number;
  rolesAllowed?: UserRole[]; intentId?: string } = {}): ApprovalRequestRecord {
  const created = createApprovalForIntent({
    workspace: fx.workspace, agentId: "default", intentId: opts.intentId ?? "intent-1", toolName: "fs.write",
    actionClass: opts.actionClass ?? "WRITE_HIGH", requestedMode: "EXECUTE", effectiveMode: "EXECUTE", riskTier: "high",
    intentPayload: { path: "out.txt" },
    quorumFloor: { requiredApprovals: opts.requiredApprovals ?? 1, requireDistinctUsers: true,
      ...(opts.rolesAllowed === undefined ? {} : { rolesAllowed: opts.rolesAllowed }) },
    ...(opts.initiator === undefined ? {} : { initiator: opts.initiator })
  });
  return loadApprovalRequestRecord({ workspace: fx.workspace, agentId: "default", approvalRequestId: created.approval.approvalId, requireValidSignature: true });
}

export const bindingOf = (request: ApprovalRequestRecord): string => approvalRequestBindingDigest(request);

/** A scripted terminal: the passwords to type, in order, and everything shown. */
export function scriptedIo(passwords: string[]): EsignIo & { shown: string[] } {
  const queue = [...passwords];
  const shown: string[] = [];
  return {
    shown,
    show: text => { shown.push(text); },
    readPassword: async () => {
      const next = queue.shift();
      if (next === undefined) throw new Error("test: no more passwords scripted");
      return next;
    }
  };
}
