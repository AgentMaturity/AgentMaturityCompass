import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import YAML from "yaml";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { renderVerifyReport, verifyAgentRun } from "../src/agent/runReport.js";
import { agentRunExitCode } from "../src/cli-trust-flags.js";
import { closeLedgerDataKeys, rotateDataKey } from "../src/ledger/encryption/dataKeys.js";
import { loadOpsPolicy, opsPolicyPath, signOpsPolicy } from "../src/ops/policy.js";
import { SessionService } from "../src/session/sessionService.js";
import { lockVault } from "../src/vault/vault.js";
import { initWorkspace } from "../src/workspace.js";
import { workspaceKeyTrust } from "./helpers/trustContext.js";

/** M2-3: a run whose payloads the verifier could not evaluate (a locked vault) is never a pass, on the single-run path too. */
const roots: string[] = [];
let workspace = "";

beforeEach(async () => {
  const root = mkdtempSync(join(tmpdir(), "amc-run-not-evaluated-"));
  roots.push(root);
  vi.stubEnv("AMC_HOME", join(root, "home"));
  vi.stubEnv("AMC_CONTROL_CHECKPOINT_DIR", join(root, "checkpoints"));
  vi.stubEnv("AMC_VAULT_PASSPHRASE", "run-not-evaluated-fixture");
  vi.stubEnv("AMC_SESSION_STORE", "sqlite");
  workspace = join(root, "ws");
  initWorkspace({ workspacePath: workspace, trustBoundaryMode: "isolated" });
  const policy = loadOpsPolicy(workspace);
  policy.opsPolicy.encryption.ledgerEncryptionEnabled = true;
  writeFileSync(opsPolicyPath(workspace), YAML.stringify(policy));
  signOpsPolicy(workspace);
  await rotateDataKey(workspace);
});
afterEach(() => {
  vi.unstubAllEnvs();
  closeLedgerDataKeys();
  for (const root of roots.splice(0)) { lockVault(join(root, "ws")); rmSync(root, { recursive: true, force: true }); }
});

function closedSession(): string {
  const session = new SessionService(workspace);
  session.open({ agentId: "default", harnessVersion: "1", compositionDigest: "c", policyDigest: "p" });
  session.startTurn({ trigger: "user" });
  session.recordUserMessage("hello");
  session.endTurn({ reason: "complete" });
  session.close({ reason: "completed" });
  return session.sessionId;
}

describe("unevaluated payloads on the single-run path", () => {
  it("verifyAgentRun carries payloadsNotEvaluated and is not ok; agent-loop verify exits 3 with NOT EVALUATED", async () => {
    const id = closedSession();
    const trust = workspaceKeyTrust(workspace);
    const open = await verifyAgentRun(workspace, id, trust);
    expect(open.payloadsNotEvaluated).toBeUndefined();
    closeLedgerDataKeys();
    lockVault(workspace);
    vi.stubEnv("AMC_VAULT_PASSPHRASE", "");
    const locked = await verifyAgentRun(workspace, id, trust);
    expect(locked.payloadsNotEvaluated?.length ?? 0).toBeGreaterThan(0);
    expect(locked.integrityOk).toBe(true);
    expect(locked.ok).toBe(false);
    expect(renderVerifyReport(locked).split("\n")[0]).toContain("NOT EVALUATED");
    expect(agentRunExitCode(locked, trust)).toBe(3);
  });
});
